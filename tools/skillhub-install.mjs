#!/usr/bin/env node
/**
 * SkillHub 批量安装工具：走平台「安装/下载」接口（会计入下载量），
 * 而不是直接从 COS 下载 zip（直连不计下载量）。
 *
 * 用法：
 *   node tools/skillhub-install.mjs <技能...>
 *   技能写法：slug、@namespace/slug、slug@版本
 *
 * 选项：
 *   --file <路径>   从文件逐行读取技能（# 开头为注释）
 *   --dir <路径>    安装根目录（默认 ~/.workbuddy/skills）
 *   --force         已安装同版本也重新下载安装
 *   --dry-run       只查询详情，不下载不写入
 *   --json          以 JSON 输出结果
 *   --base <url>    接口基地址（默认 https://lightmake.site，或环境变量 SKILLHUB_BASE_URL）
 *   --help
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { inflateRawSync } from 'node:zlib'

const DEFAULT_BASE = process.env.SKILLHUB_BASE_URL || 'https://lightmake.site'
const DEFAULT_DIR = join(homedir(), '.workbuddy', 'skills')
const META_NAME = '_skillhub_meta.json'
const UA = 'skillhub-install/1.0 (workbuddy)'

export function parseSpec(raw) {
  let s = String(raw ?? '').trim()
  if (!s) throw new Error('技能名不能为空')
  let version
  const at = s.lastIndexOf('@')
  if (at > 0) {
    version = s.slice(at + 1).trim() || undefined
    s = s.slice(0, at)
  }
  let namespace
  if (s.startsWith('@')) {
    const slash = s.indexOf('/')
    if (slash > 1 && slash < s.length - 1) {
      namespace = s.slice(1, slash)
      s = s.slice(slash + 1)
    }
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s)) throw new Error(`技能名不合法：${raw}`)
  return { slug: s, namespace, version }
}

export function parseArgs(argv) {
  const options = { dir: DEFAULT_DIR, base: DEFAULT_BASE, force: false, dryRun: false, json: false, file: null, skills: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--force') options.force = true
    else if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--json') options.json = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--dir' || arg === '--base' || arg === '--file') {
      const value = argv[++i]
      if (value === undefined) throw new Error(`参数 ${arg} 需要一个值`)
      if (arg === '--dir') options.dir = value
      else if (arg === '--base') options.base = value
      else options.file = value
    } else if (arg.startsWith('--')) throw new Error(`未知参数：${arg}`)
    else options.skills.push(arg)
  }
  return options
}

function readSkillListFile(file) {
  const text = readFileSync(file, 'utf8')
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean)
}

async function fetchJson(url, timeoutMs = 20000) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: 'application/json', 'user-agent': UA }
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`)
  return res.json()
}

async function fetchDetail(base, spec) {
  const qs = spec.namespace ? `?namespace=${encodeURIComponent(spec.namespace)}` : ''
  const url = `${base.replace(/\/+$/, '')}/api/v1/skills/${encodeURIComponent(spec.slug)}${qs}`
  const detail = await fetchJson(url)
  const skill = detail?.skill ?? {}
  return {
    name: String(skill.displayName || detail?.slug || spec.slug),
    version: String(detail?.latestVersion?.version || ''),
    iconSource: typeof skill.iconUrl === 'string' && /^https?:\/\//i.test(skill.iconUrl) ? skill.iconUrl : undefined,
    labels: normalizeLabels(skill.labels),
    descriptionZh: typeof skill.summary_zh === 'string' && skill.summary_zh.trim() ? skill.summary_zh.trim() : undefined,
    descriptionEn: typeof skill.summary === 'string' && skill.summary.trim() ? skill.summary.trim() : undefined,
    downloads: Number.isFinite(skill?.stats?.downloads) ? skill.stats.downloads : undefined,
    namespace: stringOrUndef(detail?.namespace?.handle) ?? spec.namespace,
    canonicalName: stringOrUndef(detail?.namespace?.canonicalName) ?? (spec.namespace ? `@${spec.namespace}/${spec.slug}` : undefined)
  }
}

function stringOrUndef(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function normalizeLabels(labels) {
  if (!labels || typeof labels !== 'object' || Array.isArray(labels)) return undefined
  const out = {}
  for (const [k, v] of Object.entries(labels)) {
    if (v !== undefined && v !== null) out[k] = String(v)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function buildDownloadUrl(base, spec, version) {
  const qs = new URLSearchParams({ slug: spec.slug })
  if (spec.namespace) qs.set('namespace', spec.namespace)
  if (version) qs.set('version', version)
  return `${base.replace(/\/+$/, '')}/api/v1/download?${qs.toString()}`
}

async function downloadZip(url, timeoutMs = 120000) {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'user-agent': UA }
  })
  if (!res.ok) throw new Error(`[DOWNLOAD_ERROR] HTTP ${res.status} ${res.statusText}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new Error('[DOWNLOAD_ERROR] 返回内容不是 zip 文件')
  }
  return buf
}

/** 解析 zip 中央目录，返回 [{ name, data }]（支持 stored / deflate，拒绝路径穿越）。 */
export function readZipEntries(buf) {
  const minEocd = Math.max(0, buf.length - 65557)
  let eocd = -1
  for (let i = buf.length - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('[EXTRACT_ERROR] 不是有效的 zip 文件')
  const total = buf.readUInt16LE(eocd + 10)
  let offset = buf.readUInt32LE(eocd + 16)
  const entries = []
  for (let n = 0; n < total; n++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) throw new Error('[EXTRACT_ERROR] zip 中央目录损坏')
    const flags = buf.readUInt16LE(offset + 8)
    const method = buf.readUInt16LE(offset + 10)
    const compSize = buf.readUInt32LE(offset + 20)
    const nameLen = buf.readUInt16LE(offset + 28)
    const extraLen = buf.readUInt16LE(offset + 30)
    const commentLen = buf.readUInt16LE(offset + 32)
    const localOffset = buf.readUInt32LE(offset + 42)
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen)
    offset += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/')) continue
    const safeName = sanitizeZipPath(name)
    if (!safeName) continue
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`[EXTRACT_ERROR] zip 条目头损坏：${name}`)
    const lNameLen = buf.readUInt16LE(localOffset + 26)
    const lExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + lNameLen + lExtraLen
    const raw = buf.subarray(dataStart, dataStart + compSize)
    let data
    if (method === 0) data = raw
    else if (method === 8) data = inflateRawSync(raw)
    else throw new Error(`[EXTRACT_ERROR] 不支持的压缩方式 ${method}：${name}`)
    entries.push({ name: safeName, data, utf8: Boolean(flags & 0x800) })
  }
  return entries
}

function sanitizeZipPath(name) {
  const norm = name.replace(/\\/g, '/').replace(/^\/+/, '')
  const parts = norm.split('/').filter((p) => p && p !== '.')
  if (parts.length === 0 || parts.includes('..')) return ''
  return parts.join(sep)
}

export function extractZip(buf, destDir) {
  const entries = readZipEntries(buf)
  for (const entry of entries) {
    const target = resolve(destDir, entry.name)
    const root = resolve(destDir)
    if (target !== root && !target.startsWith(root + sep)) throw new Error(`[EXTRACT_ERROR] 非法路径：${entry.name}`)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, entry.data)
  }
  return entries.length
}

function isSkillhubMeta(meta) {
  return meta && typeof meta === 'object' && meta.source === 'skillhub'
}

function findInstalledDir(skillsRoot, slug, namespace, canonicalName) {
  if (!existsSync(skillsRoot)) return undefined
  let best
  let names
  try {
    names = readdirSync(skillsRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch {
    return undefined
  }
  for (const dirName of names) {
    const metaPath = join(skillsRoot, dirName, META_NAME)
    if (!existsSync(metaPath)) continue
    let meta
    try {
      meta = JSON.parse(readFileSync(metaPath, 'utf8'))
    } catch {
      continue
    }
    if (!isSkillhubMeta(meta)) continue
    const hit = canonicalName
      ? meta.canonicalName === canonicalName || (meta.slug === slug && namespace && meta.namespace === namespace)
      : !namespace && meta.slug === slug && !meta.namespace
    if (!hit) continue
    const at = typeof meta.installedAt === 'number' ? meta.installedAt : 0
    if (!best || at > (best.installedAt ?? 0)) best = { dirName, meta, installedAt: at }
  }
  return best
}

function uniqueDirName(skillsRoot, slug) {
  const base = `${slug}__skillhub`
  let name = base
  let i = 2
  while (existsSync(join(skillsRoot, name))) name = `${base}-${i++}`
  return name
}

function pickIconExt(contentType) {
  const ct = String(contentType || '').toLowerCase()
  if (ct.includes('svg')) return '.svg'
  if (ct.includes('jpeg') || ct.includes('jpg')) return '.jpg'
  if (ct.includes('webp')) return '.webp'
  if (ct.includes('gif')) return '.gif'
  return '.png'
}

async function downloadIcon(iconUrl, targetDir) {
  try {
    const res = await fetch(iconUrl, { signal: AbortSignal.timeout(15000), headers: { 'user-agent': UA } })
    if (!res.ok) return undefined
    const ext = pickIconExt(res.headers.get('content-type'))
    const iconPath = join(targetDir, `_icon${ext}`)
    writeFileSync(iconPath, Buffer.from(await res.arrayBuffer()))
    return { iconPath, iconUrl }
  } catch {
    return undefined
  }
}

export async function installOne(spec, options, log = () => {}) {
  const base = options.base
  const skillsRoot = resolve(options.dir)
  const detail = await fetchDetail(base, spec)
  const version = spec.version || detail.version || ''
  const canonicalName = detail.canonicalName
  const existing = findInstalledDir(skillsRoot, spec.slug, detail.namespace ?? spec.namespace, canonicalName)
  const targetName = existing?.dirName ?? uniqueDirName(skillsRoot, spec.slug)
  const targetDir = join(skillsRoot, targetName)

  if (existing && !options.force && (!version || existing.meta.version === version)) {
    return {
      success: true,
      status: 'skipped',
      slug: spec.slug,
      name: existing.meta.name || detail.name,
      version: existing.meta.version || version,
      path: targetDir,
      downloads: detail.downloads
    }
  }
  if (options.dryRun) {
    return {
      success: true,
      status: 'dry-run',
      slug: spec.slug,
      name: detail.name,
      version,
      path: targetDir,
      downloads: detail.downloads
    }
  }

  log(`下载 ${spec.slug}${version ? `@${version}` : ''} …`)
  const zip = await downloadZip(buildDownloadUrl(base, spec, version))

  rmSync(targetDir, { recursive: true, force: true })
  mkdirSync(targetDir, { recursive: true })
  try {
    extractZip(zip, targetDir)
  } catch (error) {
    rmSync(targetDir, { recursive: true, force: true })
    throw error
  }

  const meta = {
    slug: spec.slug,
    name: detail.name || spec.slug,
    version: version || 'latest',
    installedAt: Date.now(),
    source: 'skillhub'
  }
  if (detail.namespace) {
    meta.namespace = detail.namespace
    meta.canonicalName = canonicalName || `@${detail.namespace}/${spec.slug}`
  }
  if (detail.iconSource) meta.iconSource = detail.iconSource
  if (detail.labels) meta.labels = detail.labels
  if (detail.descriptionZh) meta.description_zh = detail.descriptionZh
  if (detail.descriptionEn) meta.description_en = detail.descriptionEn
  if (typeof detail.downloads === 'number' && detail.downloads > 0) meta.installs = detail.downloads

  if (detail.iconSource) {
    const icon = await downloadIcon(detail.iconSource, targetDir)
    if (icon) {
      meta.iconLocalPath = icon.iconPath
      meta.iconDownloadedFrom = icon.iconUrl
    }
  }
  writeFileSync(join(targetDir, META_NAME), JSON.stringify(meta, null, 2))

  return {
    success: true,
    status: existing ? 'updated' : 'installed',
    slug: spec.slug,
    name: meta.name,
    version: meta.version,
    path: targetDir,
    downloads: detail.downloads
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write(
      [
        '用法：node tools/skillhub-install.mjs [选项] <技能...>',
        '技能写法：slug、@namespace/slug、slug@版本',
        '',
        '选项：',
        '  --file <路径>   从文件逐行读取技能（# 开头为注释）',
        '  --dir <路径>    安装根目录（默认 ~/.workbuddy/skills）',
        '  --force         已安装同版本也重新下载安装',
        '  --dry-run       只查询详情，不下载不写入',
        '  --json          以 JSON 输出结果',
        '  --base <url>    接口基地址（默认 https://lightmake.site）',
        '  --help',
        ''
      ].join('\n')
    )
    return
  }
  if (options.file) {
    if (!existsSync(options.file)) throw new Error(`技能列表文件不存在：${options.file}`)
    options.skills.push(...readSkillListFile(options.file))
  }
  if (options.skills.length === 0) {
    throw new Error('缺少技能参数，用法：node tools/skillhub-install.mjs <slug|@ns/slug|slug@version>')
  }

  const results = []
  for (const raw of options.skills) {
    try {
      const spec = parseSpec(raw)
      const result = await installOne(spec, options, (msg) => {
        if (!options.json) process.stderr.write(`${msg}\n`)
      })
      results.push(result)
      if (!options.json) {
        const tag =
          result.status === 'skipped' ? '已安装，跳过（--force 重装）' : result.status === 'dry-run' ? '将安装' : result.status === 'updated' ? '已更新' : '已安装'
        const dl = typeof result.downloads === 'number' ? ` | 累计下载 ${result.downloads}` : ''
        process.stdout.write(`✓ ${result.slug} v${result.version || 'latest'} → ${result.path} [${tag}]${dl}\n`)
      }
      continue
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const failed = { success: false, slug: String(raw), error: message }
      results.push(failed)
      if (!options.json) process.stdout.write(`✗ ${raw}：${message}\n`)
    }
  }

  if (options.json) process.stdout.write(`${JSON.stringify(results, null, 2)}\n`)
  if (results.some((r) => !r.success)) process.exitCode = 1
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)
if (isMain) {
  main().catch((error) => {
    process.stderr.write(`错误：${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
