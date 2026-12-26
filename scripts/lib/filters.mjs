import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { debug } from './debug.mjs'
import { ensureDir, hashText, stateDir, toPosix, writeJsonFile } from './fs-utils.mjs'

export const EXCLUDED_DIRS = new Set([
  '.git',
  '.svn',
  '.hg',
  '.idea',
  '.vscode',
  '.gradle',
  '.mvn',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.angular',
  '.output',
  '.turbo',
  '.parcel-cache',
  '.cache',
  '.tmp',
  '.pnpm-store',
  '.venv',
  '.pytest_cache',
  '.ruff_cache',
  '.mypy_cache',
  'venv',
  '__pycache__',
  'node_modules',
  'bower_components',
  'jspm_packages',
  'dist',
  'build',
  'out',
  'target',
  'bin',
  'obj',
  'coverage',
  'htmlcov',
  'storybook-static',
  'vendor',
  '.deep9999-skill'
])

export const ARTIFACT_DIR_NAME = /^(out|dist|build|release|bundles?)([-._](prev|old|tmp|bak|backup|copy|dist|\d)|)$/i
export const DOT_ALLOWLIST = new Set(['.github', '.storybook', '.devcontainer'])

const SOURCE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mts', '.cts', '.jsx', '.vue', '.svelte',
  '.java', '.kt', '.kts', '.groovy', '.scala',
  '.py', '.go', '.rs', '.c', '.cc', '.cpp', '.h', '.hpp', '.cs',
  '.rb', '.php', '.swift', '.dart', '.lua', '.r', '.m', '.mm',
  '.sql', '.sh', '.bash', '.ps1'
])

const BUILD_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.map', '.css', '.html'])
const HASHED_BUNDLE_NAME = /[-.][A-Za-z0-9_-]{8,}\.(js|mjs|cjs|css)$/

function norm(path) {
  return toPosix(path).replace(/^\.\//, '').replace(/\/+$/, '')
}

function isUnder(path, parent) {
  return path === parent || path.startsWith(`${parent}/`)
}

export function filtersPath(root) {
  return join(stateDir(root), 'filters.json')
}

function scanDirInfos(root) {
  const out = []
  const visit = (abs, rel, depth) => {
    let entries
    try {
      entries = readdirSync(abs, { withFileTypes: true })
    } catch {
      return
    }
    const info = { rel, files: 0, dirs: 0, ext: new Map(), samples: [], hashed: 0, skipped: false }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue
      }
      if (entry.isDirectory()) {
        info.dirs++
        const childRel = rel ? `${rel}/${entry.name}` : entry.name
        const staticSkip = EXCLUDED_DIRS.has(entry.name) || ARTIFACT_DIR_NAME.test(entry.name)
        if (staticSkip || depth >= 2) {
          out.push({
            rel: childRel,
            files: 0,
            dirs: 0,
            ext: new Map(),
            samples: [],
            hashed: 0,
            skipped: staticSkip
          })
          continue
        }
        visit(join(abs, entry.name), childRel, depth + 1)
        continue
      }
      if (!entry.isFile()) {
        continue
      }
      info.files++
      const ext = entry.name.includes('.') ? `.${entry.name.split('.').pop().toLowerCase()}` : '(none)'
      info.ext.set(ext, (info.ext.get(ext) ?? 0) + 1)
      if (HASHED_BUNDLE_NAME.test(entry.name)) {
        info.hashed++
      }
      if (info.samples.length < 3) {
        info.samples.push(entry.name)
      }
    }
    out.push(info)
  }
  visit(root, '', 0)
  return out
}

function fingerprintOf(infos, includeLines) {
  const paths = infos
    .map((info) => info.rel)
    .filter(Boolean)
    .sort()
  return hashText([...paths, '#includes', ...[...includeLines].sort()].join('\n'))
}

function extensionSummary(info) {
  return (
    [...info.ext.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([ext, count]) => `${ext}:${count}`)
      .join(' ') || '（无文件）'
  )
}

function looksLikeArtifact(info) {
  if (info.files < 20) {
    return false
  }
  let source = 0
  let built = 0
  let maps = 0
  for (const [ext, count] of info.ext) {
    if (SOURCE_EXTENSIONS.has(ext)) {
      source += count
    }
    if (BUILD_EXTENSIONS.has(ext)) {
      built += count
    }
    if (ext === '.map') {
      maps += count
    }
  }
  if (source > 0 || built / info.files < 0.85) {
    return false
  }
  return maps > 0 || info.hashed > 0
}

function readIncludeFile(root) {
  const out = []
  for (const name of ['.deep9999', '.deep9999-skill-includes']) {
    const file = join(root, name)
    if (!existsSync(file)) {
      continue
    }
    try {
      for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
        const line = raw.trim()
        if (!line || line.startsWith('#') || /[*?[\]]/.test(line)) {
          continue
        }
        const rel = norm(line.replace(/^\//, ''))
        if (rel && rel !== '.' && rel !== '..') {
          out.push(rel)
        }
      }
    } catch {
      // 忽略不可读条目
    }
  }
  return out
}

function readGitignoreDirs(root) {
  const file = join(root, '.gitignore')
  if (!existsSync(file)) {
    return []
  }
  const out = []
  try {
    for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const line = raw.trim()
      if (!line || line.startsWith('#') || line.startsWith('!') || /[*?[\]]/.test(line)) {
        continue
      }
      const rel = norm(line.replace(/^\//, ''))
      if (!rel || rel === '.' || rel === '..') {
        continue
      }
      try {
        if (existsSync(join(root, rel))) {
          out.push(rel)
        }
      } catch {
        // 忽略不可读条目
      }
    }
  } catch {
    return []
  }
  return out
}

function ruleExcludes(root, infos, includes) {
  const excludes = []
  const seen = new Set()
  const push = (path, reason, source) => {
    const key = norm(path)
    if (!key || seen.has(key)) {
      return
    }
    if (excludes.some((item) => isUnder(key, item.path))) {
      return
    }
    seen.add(key)
    excludes.push({ path: key, reason, source })
  }
  const allowed = (rel) =>
    includes.some((item) => isUnder(rel, item)) ||
    rel.split('/').some((part) => DOT_ALLOWLIST.has(part))

  for (const info of infos) {
    if (!info.rel) {
      continue
    }
    const name = info.rel.slice(info.rel.lastIndexOf('/') + 1)
    if (EXCLUDED_DIRS.has(name)) {
      push(info.rel, name === '.deep9999-skill' ? 'Skill 状态目录' : '固定排除的依赖/缓存目录', 'rule')
      continue
    }
    if (ARTIFACT_DIR_NAME.test(name)) {
      push(info.rel, '构建残留目录（产物词 + 版本后缀）', 'rule')
      continue
    }
    if (name.startsWith('.') && !allowed(info.rel)) {
      push(info.rel, '点开头目录默认不检索', 'dot')
      continue
    }
    if (looksLikeArtifact(info)) {
      push(info.rel, `无源码文件，${extensionSummary(info)}`, 'artifact')
    }
  }
  for (const rel of readGitignoreDirs(root)) {
    if (!allowed(rel)) {
      push(rel, '.gitignore 忽略', 'gitignore')
    }
  }
  if (!seen.has('.deep9999-skill')) {
    push('.deep9999-skill', 'Skill 状态目录', 'rule')
  }
  return excludes.filter(
    (item) => !excludes.some((other) => other !== item && isUnder(item.path, other.path))
  )
}

function normalizeStringList(value) {
  if (!Array.isArray(value)) {
    return []
  }
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') {
      continue
    }
    const path = norm(item)
    if (path && !out.includes(path)) {
      out.push(path)
    }
  }
  return out
}

export function loadOrCreateFilters(root, options = {}) {
  const path = filtersPath(root)
  const existing = (() => {
    try {
      if (!existsSync(path)) {
        return null
      }
      const parsed = JSON.parse(readFileSync(path, 'utf8'))
      return parsed && parsed.version === 1 && Array.isArray(parsed.excludes) ? parsed : null
    } catch {
      return null
    }
  })()

  const includeFile = readIncludeFile(root)
  const includes = [...new Set([...normalizeStringList(existing?.includes), ...includeFile])]
  const extraExcludes = normalizeStringList(existing?.extraExcludes)
  const infos = scanDirInfos(root)
  const fingerprint = fingerprintOf(infos, includes)
  const shouldRebuild = options.refresh || !existing || existing.fingerprint !== fingerprint

  debug('filters', 'resolved filters', {
    root,
    cacheHit: Boolean(existing) && !shouldRebuild,
    fingerprint,
    existingFingerprint: existing?.fingerprint,
    refresh: Boolean(options.refresh)
  })

  if (!shouldRebuild) {
    return existing
  }

  const auto = ruleExcludes(root, infos, includes)
  const extraEntries = extraExcludes.map((item) => ({
    path: item,
    reason: '用户 extraExcludes',
    source: 'user'
  }))
  const merged = [...auto]
  for (const entry of extraEntries) {
    if (!merged.some((item) => item.path === entry.path)) {
      merged.push(entry)
    }
  }

  const config = {
    version: 1,
    fingerprint,
    generatedAt: new Date().toISOString(),
    includes,
    extraExcludes,
    excludes: merged
  }

  if (options.write !== false) {
    ensureDir(stateDir(root))
    writeJsonFile(path, config)
    debug('filters', 'wrote filters config', {
      path,
      excludes: merged.length,
      includes: includes.length
    })
  }
  return config
}

export function makeFilterMatcher(config) {
  const excludes = [
    ...(config.excludes ?? []).map((item) => norm(item.path)),
    ...normalizeStringList(config.extraExcludes)
  ].filter(Boolean)
  const includes = normalizeStringList(config.includes)
  const isIncluded = (rel) => includes.some((item) => isUnder(rel, item))
  return {
    config,
    isIncluded,
    isExcluded(relPath, isDir = false) {
      const rel = norm(relPath)
      if (!rel) {
        return false
      }
      if (isIncluded(rel)) {
        return false
      }
      if (isDir && includes.some((item) => item.startsWith(`${rel}/`))) {
        return false
      }
      return excludes.some((item) => rel === item || rel.startsWith(`${item}/`))
    }
  }
}

export function describeFilters(config, maxItems = 12) {
  const items = (config.excludes ?? []).slice(0, maxItems).map((item) => item.path)
  const more = (config.excludes ?? []).length - items.length
  return more > 0 ? `${items.join(', ')} …（共 ${config.excludes.length} 项）` : items.join(', ')
}

export function filtersFileExists(root) {
  try {
    return statSync(filtersPath(root)).isFile()
  } catch {
    return false
  }
}
