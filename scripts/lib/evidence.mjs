import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { optString } from './args.mjs'
import { prepareOutlineContext } from './parser.mjs'
import { debug } from './debug.mjs'
import { loadOrCreateFilters, makeFilterMatcher } from './filters.mjs'
import { resolveInsideRoot } from './fs-utils.mjs'
import { buildOutline } from './outline.mjs'
import { walkProjectFiles } from './search.mjs'

const PRODUCT_SEGMENTS = new Set([
  'node_modules',
  'oh_modules',
  'dist',
  'build',
  'out',
  'release',
  'target',
  'vendor',
  '.git'
])

/** 常见构建产物位置；只做浅层探测，不递归整个仓库。 */
const ARTIFACT_CANDIDATES = [
  'out/main/index.js',
  'out/preload/index.js',
  'out',
  'dist',
  'build',
  'release',
  'desktop/out/main/index.js',
  'desktop/out',
  'desktop/dist',
  'desktop/release',
  'desktop/resources/builtin-plugins/com.deep9999.system/index.html',
  'desktop/resources/builtin-plugins/com.deep9999.system',
  'desktop/resources/builtin-plugins',
  'resources/builtin-plugins',
  'app/build/outputs/apk',
  'entry/build/default',
  'build/default'
]

const INDEX_EXTENSIONS = new Set([
  '.ts', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.java', '.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hxx',
  '.cs', '.go', '.rs', '.kt', '.kts', '.php', '.rb', '.swift', '.m', '.mm',
  '.html', '.htm', '.css', '.json', '.yaml', '.yml', '.elm', '.ql',
  '.dart', '.toml', '.erb', '.ejs', '.svelte', '.systemrdl'
])
const INDEX_KINDS = new Set(['function', 'method', 'class', 'constructor'])
const MAX_INDEX_FILES = 4000
const MAX_INDEX_FILE_BYTES = 1_500_000
const ALLOWED_SCOPES = new Set(['runtime', 'artifacts', 'duplicates', 'files'])

function hashFile(absolute) {
  return createHash('sha256').update(readFileSync(absolute)).digest('hex').slice(0, 8)
}

function isProductPath(relPath) {
  return relPath.split(/[\\/]/).some((segment) => PRODUCT_SEGMENTS.has(segment))
}

function relativePath(root, absolute) {
  return relative(root, absolute).split(/[\\/]/).join('/')
}

function gitOutput(root, args) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    return null
  }
}

function defaultRuntimeEvidencePaths() {
  const paths = []
  if (process.platform === 'win32') {
    if (process.env.APPDATA) {
      paths.push(join(process.env.APPDATA, 'deep9999-desktop', 'runtime-evidence.json'))
    }
  } else if (process.platform === 'darwin') {
    paths.push(
      join(homedir(), 'Library', 'Application Support', 'deep9999-desktop', 'runtime-evidence.json')
    )
  } else {
    const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
    paths.push(join(configHome, 'deep9999-desktop', 'runtime-evidence.json'))
  }
  return paths
}

function runtimeEvidence(runtimeFile) {
  try {
    const explicit = runtimeFile || process.env.DEEP9999_RUNTIME_EVIDENCE
    let file = null
    if (explicit) {
      file = explicit
      if (!existsSync(file)) {
        return {
          status: 'unavailable',
          confidence: 'low',
          reason: `指定的 runtime-evidence.json 不存在：${file}`
        }
      }
    } else {
      file = defaultRuntimeEvidencePaths().find((candidate) => existsSync(candidate)) ?? null
      if (!file) {
        return {
          status: 'unavailable',
          confidence: 'low',
          reason: '宿主未写入 runtime-evidence.json（可能不在桌面宿主内运行）'
        }
      }
    }
    const data = JSON.parse(readFileSync(file, 'utf8'))
    return { status: 'available', confidence: 'high', data, path: file }
  } catch (error) {
    const code = error && typeof error === 'object' ? error.code : undefined
    const reason =
      code === 'EACCES' || code === 'EPERM'
        ? `读取 runtime-evidence.json 被拒绝（${code}）；宿主沙箱可能禁止读取工作区外文件，可用 --runtime-file 或 DEEP9999_RUNTIME_EVIDENCE 指定可读路径`
        : error instanceof Error
          ? error.message
          : String(error)
    return { status: 'unavailable', confidence: 'low', reason }
  }
}

function walkNewest(root, absolute, depth, state) {
  if (state.seen > 400 || depth > 4) {
    return
  }
  let entries = []
  try {
    entries = readdirSync(absolute)
  } catch {
    return
  }
  for (const name of entries) {
    if (state.seen > 400) {
      return
    }
    if (PRODUCT_SEGMENTS.has(name) || name === 'build-meta.json') {
      continue
    }
    const child = join(absolute, name)
    let stat
    try {
      stat = statSync(child)
    } catch {
      continue
    }
    state.seen++
    if (stat.isDirectory()) {
      walkNewest(root, child, depth + 1, state)
    } else if (!state.newest || stat.mtimeMs > state.newest.mtime) {
      state.newest = { path: relativePath(root, child), mtime: stat.mtimeMs, size: stat.size }
    }
  }
}

function readBuildMeta(dir) {
  const file = join(dir, 'build-meta.json')
  if (!existsSync(file)) {
    return null
  }
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function countOf(text, keyword) {
  if (!text || !keyword) {
    return 0
  }
  let count = 0
  let at = 0
  while (true) {
    const index = text.indexOf(keyword, at)
    if (index < 0) {
      break
    }
    count++
    at = index + keyword.length
  }
  return count
}

/**
 * 关键字是否在产物里：先查产物正文，查不到再查同目录 build-meta.json 的 strings。
 * 混淆产物正文是 base64，中文基本只会在 strings 里命中。
 */
function checkContains(absolute, meta, keywords) {
  let raw = ''
  try {
    const stat = statSync(absolute)
    if (stat.isFile() && stat.size <= 4 * 1024 * 1024) {
      raw = readFileSync(absolute, 'utf8')
    }
  } catch {
    raw = ''
  }
  const fromMeta = meta?.strings?.join('\n') ?? ''
  return keywords.map((keyword) => {
    const fileHits = countOf(raw, keyword)
    const metaHits = countOf(fromMeta, keyword)
    return {
      keyword,
      count: fileHits + metaHits,
      via: fileHits > 0 ? 'file' : metaHits > 0 ? 'meta' : 'none'
    }
  })
}

function artifactEvidence(root, contains) {
  if (!root) {
    return { status: 'unavailable', confidence: 'low', items: [], reason: '没有当前项目根目录' }
  }
  const items = []
  for (const candidate of ARTIFACT_CANDIDATES) {
    const absolute = join(root, candidate)
    if (!existsSync(absolute)) {
      continue
    }
    let stat
    try {
      stat = statSync(absolute)
    } catch {
      continue
    }
    if (stat.isFile()) {
      items.push({ path: candidate, mtime: stat.mtimeMs, size: stat.size })
      continue
    }
    const state = { newest: null, seen: 0 }
    walkNewest(root, absolute, 1, state)
    if (state.newest) {
      items.push(state.newest)
    }
  }
  const unique = [...new Map(items.map((item) => [item.path, item])).values()].sort(
    (left, right) => right.mtime - left.mtime
  )
  if (unique.length === 0) {
    return {
      status: 'unavailable',
      confidence: 'low',
      items: [],
      reason: '未发现常见构建产物目录'
    }
  }
  return {
    status: 'available',
    confidence: 'medium',
    items: unique.slice(0, 6).map((item) => {
      const absolute = join(root, item.path)
      const meta = readBuildMeta(dirname(absolute))
      return {
        ...item,
        version: meta?.version,
        builtAt: meta?.builtAt,
        contains: contains.length > 0 ? checkContains(absolute, meta, contains) : undefined
      }
    })
  }
}

function fileEvidence(root, paths, contains) {
  if (!root || paths.length === 0) {
    return { status: 'unavailable', confidence: 'low', items: [] }
  }
  const items = paths.slice(0, 12).map((path) => {
    try {
      const { abs } = resolveInsideRoot(root, path, { safe: true })
      const stat = statSync(abs)
      if (!stat.isFile()) {
        return { path, error: '不是文件' }
      }
      return {
        path,
        hash: hashFile(abs),
        mtime: stat.mtimeMs,
        size: stat.size,
        contains:
          contains.length > 0
            ? checkContains(abs, readBuildMeta(dirname(abs)), contains)
            : undefined
      }
    } catch (error) {
      return {
        path,
        error: error instanceof Error ? error.message : '读取失败（文件不存在或无权限）'
      }
    }
  })
  const ok = items.filter((item) => !item.error).length
  const status = ok === items.length ? 'available' : ok > 0 ? 'partial' : 'unavailable'
  return { status, confidence: ok > 0 ? 'high' : 'low', items }
}

function isIndexableFile(rel) {
  const name = rel.slice(rel.lastIndexOf('/') + 1)
  if (name.startsWith('.')) {
    return false
  }
  if (/\.d\.ts$/.test(name) || /\.min\.(js|css|mjs|cjs)$/.test(name) || /\.bundle\.(js|mjs|cjs)$/.test(name)) {
    return false
  }
  if (/(^|\/)index\.js$/.test(rel) && !/(^|\/)src\//.test(rel)) {
    return false
  }
  const dot = name.lastIndexOf('.')
  return dot > 0 && INDEX_EXTENSIONS.has(name.slice(dot).toLowerCase())
}

/**
 * 重复定义索引：用技能内置的 tree-sitter 解析扫描过滤后的源码文件。
 * 无外部依赖，覆盖内置语法包支持的语言。
 */
async function duplicateEvidence(root, symbol) {
  if (!root) {
    return { status: 'unavailable', confidence: 'low', groups: [], reason: '没有当前项目根目录' }
  }
  let indexes
  try {
    const filters = loadOrCreateFilters(root, { write: false, debug })
    const matcher = makeFilterMatcher(filters)
    const walked = walkProjectFiles(root, matcher, { includeIgnored: false })
    const extensions = [...new Set(walked.files.map((file) => extname(file.rel).toLowerCase()))]
    const outlineContext = await prepareOutlineContext(root, { extensions })
    const defs = new Map()
    let files = 0
    let truncated = false
    for (const file of walked.files) {
      if (files >= MAX_INDEX_FILES) {
        truncated = true
        break
      }
      if (file.size > MAX_INDEX_FILE_BYTES || !isIndexableFile(file.rel)) {
        continue
      }
      let content
      try {
        content = readFileSync(file.abs, 'utf8')
      } catch {
        continue
      }
      files++
      const tree = buildOutline(file.rel, content, { treeSitter: outlineContext?.treeSitter })
      for (const node of tree.flat) {
        if (!INDEX_KINDS.has(node.kind) || !node.name) {
          continue
        }
        const list = defs.get(node.name) ?? []
        list.push({
          name: node.name,
          file: file.rel,
          line: node.start,
          kind: node.kind,
          product: isProductPath(file.rel)
        })
        defs.set(node.name, list)
      }
    }
    indexes = { defs, files, truncated }
  } catch (error) {
    return {
      status: 'unavailable',
      confidence: 'low',
      groups: [],
      reason: error instanceof Error ? error.message : String(error)
    }
  }

  const renderGroup = (name, list) => ({
    name,
    locations: list.slice(0, 4).map((def) => ({
      path: def.file,
      line: def.line,
      kind: def.kind,
      product: def.product
    }))
  })

  if (symbol) {
    const defs = indexes.defs.get(symbol) ?? []
    return {
      status: defs.length > 0 ? 'available' : 'unavailable',
      confidence: defs.length > 1 ? 'high' : 'medium',
      index: indexes,
      groups: defs.length > 0 ? [renderGroup(symbol, defs)] : [],
      reason: defs.length === 0 ? `索引里没有符号 ${symbol}` : undefined
    }
  }

  const groups = [...indexes.defs.entries()]
    .filter(([, defs]) => defs.length > 1)
    .sort((left, right) => right[1].length - left[1].length)
    .slice(0, 10)
    .map(([name, defs]) => renderGroup(name, defs))

  return {
    status: groups.length > 0 ? 'available' : 'unavailable',
    confidence: 'medium',
    index: indexes,
    groups,
    reason: groups.length === 0 ? '索引里没有发现重复定义' : undefined
  }
}

function formatTime(value) {
  if (value === undefined || value === '') {
    return '-'
  }
  const date = typeof value === 'number' ? new Date(value) : new Date(value)
  if (Number.isNaN(date.getTime())) {
    return String(value)
  }
  return date.toLocaleString('sv-SE', { hour12: false })
}

function parseCommaList(raw) {
  if (raw === undefined || raw === true || raw === null) {
    return []
  }
  const items = []
  for (const part of String(raw).split(/[,，\n]/)) {
    const value = part.trim()
    if (value && !items.includes(value)) {
      items.push(value)
    }
  }
  return items
}

/**
 * 取证：运行版本、构建产物、重复定义、文件 hash。
 *
 * 每一项都带 status / confidence / reason，缺证据时明确写 unavailable，
 * 绝不把「拿不到」当成「没问题」。
 */
export async function collectEvidence(root, request = {}, runtimeFile = undefined) {
  const requestedScopes = Array.isArray(request.scope)
    ? request.scope
    : request.scope
      ? parseCommaList(request.scope)
      : []
  const scopes = requestedScopes.length ? requestedScopes : ['runtime', 'artifacts']
  const unknown = scopes.filter((scope) => !ALLOWED_SCOPES.has(scope))
  if (unknown.length > 0) {
    throw new Error(`scope 只能是 runtime/artifacts/duplicates/files：${unknown.join(', ')}`)
  }
  const want = (scope) => scopes.includes(scope)
  const paths = request.paths ?? []
  const contains = (request.contains ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 10)

  const runtime = want('runtime') ? runtimeEvidence(runtimeFile) : null
  const gitCommit = root ? gitOutput(root, ['rev-parse', '--short', 'HEAD']) : null
  const gitChanged = root ? gitOutput(root, ['status', '--porcelain', '-uno']) : null
  const artifacts = want('artifacts') ? artifactEvidence(root, contains) : null
  const files = want('files') || paths.length > 0 ? fileEvidence(root, paths, contains) : null
  const duplicates =
    want('duplicates') || request.symbol ? await duplicateEvidence(root, request.symbol) : null

  const missing = []
  if (runtime && runtime.status === 'unavailable') {
    missing.push(`runtime：${runtime.reason ?? '不可用'}`)
  }
  if (artifacts && artifacts.status === 'unavailable') {
    missing.push(`artifacts：${artifacts.reason ?? '不可用'}`)
  }
  if (duplicates && duplicates.status === 'unavailable') {
    missing.push(`duplicates：${duplicates.reason ?? '不可用'}`)
  }

  let verdict = runtime ? 'matched' : 'static_only'
  const newestSource =
    files?.items
      .filter((item) => item.mtime)
      .reduce((max, item) => Math.max(max, item.mtime ?? 0), 0) ?? 0
  const newestArtifact = artifacts?.items.reduce((max, item) => Math.max(max, item.mtime), 0) ?? 0
  const runtimeStarted = runtime?.data?.startedAt
    ? new Date(String(runtime.data.startedAt)).getTime()
    : 0

  if (runtime && runtime.status === 'unavailable') {
    verdict = 'insufficient_runtime_evidence'
  } else if (newestSource > 0 && newestArtifact > 0 && newestArtifact < newestSource) {
    verdict = 'stale_build'
  } else if (runtimeStarted > 0 && newestArtifact > runtimeStarted) {
    verdict = 'stale_runtime'
  } else if (runtimeStarted > 0 && newestSource > runtimeStarted) {
    verdict = 'stale_runtime'
  }

  const renderContains = (path, hits) => {
    if (!hits) {
      return []
    }
    return hits.map((hit) =>
      hit.via === 'none'
        ? `[EV-contains] ${path} ${hit.keyword} 未命中（产物正文与 build-meta.strings 均无；混淆产物属正常，查明文源码）`
        : `[EV-contains] ${path} ${hit.keyword} 命中 x${hit.count}（${hit.via === 'file' ? '产物正文' : 'build-meta.strings'}）`
    )
  }

  const lines = []
  lines.push(
    `【证据】verdict=${verdict} runtime=${runtime?.status ?? 'skipped'} artifacts=${artifacts?.status ?? 'skipped'} duplicates=${duplicates?.status ?? 'skipped'}`
  )

  if (runtime) {
    if (runtime.status === 'available' && runtime.data) {
      const data = runtime.data
      lines.push(
        `[EV-runtime] packaged=${data.isPackaged ?? '?'} pid=${data.pid ?? '?'} started=${formatTime(String(data.startedAt ?? ''))} version=${data.version ?? '?'}`
      )
      lines.push(`[EV-runtime] appPath=${data.appPath ?? '?'} execPath=${data.execPath ?? '?'}`)
      if (data.buildTime) {
        lines.push(`[EV-runtime] buildTime=${formatTime(String(data.buildTime))}`)
      }
    } else {
      lines.push(`[EV-runtime] unavailable：${runtime.reason ?? '未知原因'}`)
    }
  }
  if (root) {
    lines.push(
      `[EV-git] commit=${gitCommit ?? '不在 git 仓库或无权限'} changed=${gitChanged ? gitChanged.split('\n').filter(Boolean).length : '?'}`
    )
  }
  if (artifacts) {
    if (artifacts.status === 'available') {
      for (const item of artifacts.items.slice(0, 4)) {
        const version = item.version ? ` version=${item.version}` : ''
        lines.push(`[EV-artifact] ${item.path} ${formatTime(item.mtime)} size=${item.size}${version}`)
        lines.push(...renderContains(item.path, item.contains))
      }
    } else {
      lines.push(`[EV-artifact] unavailable：${artifacts.reason ?? '未发现产物'}`)
    }
  }
  if (files) {
    if (files.items.length === 0) {
      lines.push('[EV-file] unavailable：没有可读的 paths')
    } else {
      for (const item of files.items) {
        lines.push(
          item.error
            ? `[EV-file] ${item.path} error=${item.error}`
            : `[EV-file] ${item.path} hash=${item.hash} mtime=${formatTime(item.mtime)} size=${item.size}`
        )
        lines.push(...renderContains(item.path, item.contains))
      }
    }
  }
  if (duplicates) {
    if (duplicates.status === 'available') {
      const total = duplicates.index
        ? [...duplicates.index.defs.values()].filter((defs) => defs.length > 1).length
        : duplicates.groups.length
      lines.push(
        `[EV-dup] 重复定义组=${total} 索引文件=${duplicates.index?.files ?? '?'} 语法缺失=0（内置 tree-sitter 索引）`
      )
      for (const group of duplicates.groups) {
        lines.push(`[EV-dup] ${group.name} x${group.locations.length}`)
        for (const location of group.locations) {
          lines.push(
            `  - ${location.path}:${location.line} ${location.kind} ${location.product ? '产物' : '源码'}`
          )
        }
      }
      if (duplicates.index?.truncated) {
        lines.push(`[EV-dup] 索引达到 ${MAX_INDEX_FILES} 文件上限，已截断`)
      }
    } else {
      lines.push(`[EV-dup] unavailable：${duplicates.reason ?? '不可用'}`)
    }
  }

  if (missing.length > 0) {
    lines.push(`[EV-missing] ${missing.join('；')}`)
  }

  return lines.join('\n')
}

export async function runEvidence(root, options = {}) {
  const scopes = parseCommaList(options.scope)
  const paths = parseCommaList(options.paths).slice(0, 12)
  const contains = parseCommaList(options.contains).slice(0, 10)
  const symbol = optString(options, 'symbol', '').trim() || undefined
  const runtimeFile = optString(options, 'runtimeFile', '').trim() || undefined
  debug('evidence', 'collect requested', { scopes, paths, contains, symbol, runtimeFile })
  const output = await collectEvidence(root, { scope: scopes, symbol, paths, contains }, runtimeFile)
  debug('evidence', 'collected', { lines: output.split('\n').length })
  return output
}
