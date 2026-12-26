import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const LONG_LINE_HEAD = 50
export const LONG_LINE_TAIL = 50
export const LONG_LINE_LIMIT = 500
export const LONG_LINE_KEYWORD_CONTEXT = 50
export const LONG_LINE_MARKER = '…（中间省略 '
export const LONG_LINE_HINT = `超长行（>${LONG_LINE_LIMIT} 字符）已按前 ${LONG_LINE_HEAD} / 后 ${LONG_LINE_TAIL} 字符截断（中间省略），命中关键词在省略区时另附前后各 ${LONG_LINE_KEYWORD_CONTEXT} 字符；完整内容请把前 ${LONG_LINE_HEAD} 字符和后 ${LONG_LINE_TAIL} 字符分别填入 read_long_line --path <file> --start <start> --end <end>`

export function isLongLine(text) {
  return String(text ?? '').length > LONG_LINE_LIMIT
}

export function truncateLongLine(text, keywords = '') {
  const line = String(text ?? '')
  if (line.length <= LONG_LINE_LIMIT) {
    return line
  }
  const head = line.slice(0, LONG_LINE_HEAD)
  const tail = line.slice(-LONG_LINE_TAIL)
  const from = LONG_LINE_HEAD
  const to = line.length - LONG_LINE_TAIL
  const lower = line.toLowerCase()
  const words = (Array.isArray(keywords) ? keywords : [keywords])
    .map((word) => String(word ?? '').trim().toLowerCase())
    .filter(Boolean)
  const windows = []
  for (const word of words) {
    const at = lower.indexOf(word, from)
    if (at >= 0 && at + word.length <= to) {
      windows.push([
        Math.max(from, at - LONG_LINE_KEYWORD_CONTEXT),
        Math.min(to, at + word.length + LONG_LINE_KEYWORD_CONTEXT)
      ])
    }
  }
  if (windows.length === 0) {
    return `${head}…（中间省略 ${to - from} 字符）…${tail}`
  }
  windows.sort((a, b) => a[0] - b[0])
  const merged = []
  for (const window of windows) {
    const last = merged[merged.length - 1]
    if (last && window[0] <= last[1]) {
      last[1] = Math.max(last[1], window[1])
    } else {
      merged.push([...window])
    }
  }
  const parts = [head]
  let cursor = from
  for (const [start, end] of merged) {
    if (start > cursor) {
      parts.push(`…（中间省略 ${start - cursor} 字符）…`)
    }
    parts.push(line.slice(start, end))
    cursor = end
  }
  if (to > cursor) {
    parts.push(`…（中间省略 ${to - cursor} 字符）…`)
  }
  parts.push(tail)
  return parts.join('')
}

export function hasLongLineMarker(text) {
  return String(text ?? '').includes(LONG_LINE_MARKER)
}

const CORE_FILE_CACHE = new Map()

function coreFileLines(root, rel) {
  const key = `${root}\u0000${rel}`
  if (CORE_FILE_CACHE.has(key)) {
    return CORE_FILE_CACHE.get(key)
  }
  let lines = null
  try {
    const raw = readFileSync(join(root, rel), 'utf8')
    const content = raw.startsWith('\uFEFF') ? raw.slice(1) : raw
    lines = content.split(/\r?\n/)
  } catch {
    lines = null
  }
  CORE_FILE_CACHE.set(key, lines)
  return lines
}

function detectCoreHeaderPath(root, line) {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('【')) {
    return null
  }
  const matched =
    /^(.+?)\s+\([^()]*\d+\s*行\)\s*$/.exec(trimmed) ||
    /^(.+?)\s+range\[\d+,\d+\]/.exec(trimmed)
  if (!matched) {
    return null
  }
  const candidate = matched[1].trim()
  if (!candidate || candidate.includes(' | ')) {
    return null
  }
  try {
    if (statSync(join(root, candidate)).isFile()) {
      return candidate
    }
  } catch {
    return null
  }
  return null
}

function splitCoreCodeLine(line) {
  const keywordLine = /^(.*?:\s*L(\d+)\s*\|\s*)(.*)$/.exec(line)
  if (keywordLine) {
    return { prefix: keywordLine[1], lineNo: Number(keywordLine[2]), body: keywordLine[3] }
  }
  const numberedLine = /^(\s*(\d+)\s*\|\s*)(.*)$/.exec(line)
  if (numberedLine) {
    return { prefix: numberedLine[1], lineNo: Number(numberedLine[2]), body: numberedLine[3] }
  }
  return null
}

/**
 * 对 core 渲染的 scan/search 文本做二次处理：
 * 超长原文行统一改为“前 50 字符 + 中间省略提示 + 后 50 字符”，命中关键词落在省略区时另附前后各 50 字符，保证各命令输出一致。
 */
export function sanitizeCoreContent(content, root) {
  const source = String(content ?? '')
  if (!source) {
    return { content: source, truncated: false }
  }
  const output = []
  let currentRel = null
  let truncated = false
  for (const line of source.split('\n')) {
    const headerRel = root ? detectCoreHeaderPath(root, line) : null
    if (headerRel) {
      currentRel = headerRel
      output.push(line)
      continue
    }
    const parsed = splitCoreCodeLine(line)
    if (!parsed) {
      output.push(line)
      continue
    }
    const keyword = /^(.+?):\s*L\d+\s*\|\s*$/.exec(parsed.prefix)?.[1] ?? ''
    const rawLines = currentRel ? coreFileLines(root, currentRel) : null
    const raw = rawLines && parsed.lineNo >= 1 ? rawLines[parsed.lineNo - 1] : undefined
    if (typeof raw === 'string' && raw.length > LONG_LINE_LIMIT) {
      output.push(`${parsed.prefix}${truncateLongLine(raw, keyword)}`)
      truncated = true
      continue
    }
    if (parsed.body.length > LONG_LINE_LIMIT) {
      output.push(`${parsed.prefix}${truncateLongLine(parsed.body, keyword)}`)
      truncated = true
      continue
    }
    output.push(line)
  }
  return { content: output.join('\n'), truncated }
}
