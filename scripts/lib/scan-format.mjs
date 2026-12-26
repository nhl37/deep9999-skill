import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const HIT_LINE_MAX_CHARS = 120
const HIT_WINDOW_BEFORE = 50
const HIT_WINDOW_AFTER = 60

const CJK_PATTERN = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/
const BROAD_STAT_PATTERN = /([^、：\s][^、]*?)\s+\d+\s+处（泛词，见单独区域）/g
const FILE_HEADER_PATTERN = /^(.*?) \((\d+(?:\.\d+)?[KMG]?B) · (\d+) 行\)$/
const HIT_PATTERN = /^(\s+)([^:]+): L(\d[\d、,，\-~…]*)(?: \| (.*))?$/
const CONTEXT_PATTERN = /^\s+\d+(?:-\d+)? \| /
const CONTEXT_LINE_PATTERN = /^\s+(\d+(?:-\d+)?)(?: \| (.*))?$/
const SINGLE_LINE_PATTERN = /^(\d+)$/
const BROAD_SINGLE_LINE_PATTERN = /^L(\d+)$/
const BROAD_GROUP_PATTERN = /「(.+?)」/
const BROAD_ENTRY_PATTERN = /^(\s*)- (.+?)：(.+?)（(\d+) 行）(.*)$/
const BROAD_LOC_PATTERN = /L(\d+)/g

/** 中文按 1 字符≈1 token、其他字符按 4 字符≈1 token 估算，贴近常见模型的混合文本比例。 */
export function estimateTokens(text) {
  const value = String(text ?? '')
  let cjk = 0
  let other = 0
  for (const char of value) {
    if (CJK_PATTERN.test(char)) {
      cjk++
    } else {
      other++
    }
  }
  return Math.ceil(cjk + other / 4)
}

/**
 * 命中行只保留关键词附近的窗口（超长行已被 long-line 截断的保持不变）。
 * 单行命中仍需保留内容，过短的行原样返回。
 */
export function clipHitLineCode(code, keywords = []) {
  const line = String(code ?? '')
  if (!line || line.length <= HIT_LINE_MAX_CHARS) {
    return line
  }
  if (line.includes('中间省略')) {
    return line
  }
  const lower = line.toLowerCase()
  let bestIndex = -1
  let bestKeyword = ''
  for (const keyword of keywords) {
    const needle = String(keyword ?? '').toLowerCase()
    if (!needle) {
      continue
    }
    const at = lower.indexOf(needle)
    if (at >= 0 && (bestIndex < 0 || at < bestIndex)) {
      bestIndex = at
      bestKeyword = needle
    }
  }
  if (bestIndex < 0) {
    return `${line.slice(0, HIT_LINE_MAX_CHARS)}…`
  }
  const start = Math.max(0, bestIndex - HIT_WINDOW_BEFORE)
  const end = Math.min(line.length, bestIndex + bestKeyword.length + HIT_WINDOW_AFTER)
  return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`
}

function parseBroadWords(statLine) {
  const words = new Set()
  if (!statLine) {
    return words
  }
  let match
  BROAD_STAT_PATTERN.lastIndex = 0
  while ((match = BROAD_STAT_PATTERN.exec(statLine)) !== null) {
    const word = match[1].trim()
    if (word) {
      words.add(word)
    }
  }
  return words
}

function parseHitLine(rawLine, match) {
  const indent = match[1]
  const keywordRaw = match[2].trim()
  const keywords = keywordRaw.split(/[+＋]/).map((item) => item.trim()).filter(Boolean)
  const loc = match[3]
  const code = match[4]
  const single = SINGLE_LINE_PATTERN.exec(loc)
  return {
    type: 'hit',
    indent: indent.length,
    indentText: indent,
    keywords,
    loc,
    lineNo: single ? Number(single[1]) : null,
    code: code ?? null,
    children: []
  }
}

function mergeHitNodes(hits) {
  const merged = []
  const byLine = new Map()
  for (const hit of hits) {
    if (hit.lineNo !== null) {
      const existing = byLine.get(hit.lineNo)
      if (existing) {
        for (const keyword of hit.keywords) {
          if (!existing.keywords.includes(keyword)) {
            existing.keywords.push(keyword)
          }
        }
        if (!existing.code && hit.code) {
          existing.code = hit.code
        }
        continue
      }
      byLine.set(hit.lineNo, hit)
    }
    merged.push(hit)
  }
  return merged
}

function filterNode(node, broadWords) {
  if (node.type === 'hit') {
    node.keywords = node.keywords.filter((keyword) => !broadWords.has(keyword))
    if (node.keywords.length === 0) {
      node.children = []
      return false
    }
    return true
  }
  const kept = []
  for (const child of node.children) {
    if (filterNode(child, broadWords)) {
      kept.push(child)
    }
  }
  node.children = kept
  if (node.type === 'header') {
    return kept.length > 0
  }
  return kept.length > 0
}

function countHitNodes(node) {
  if (node.type === 'hit') {
    return 1
  }
  return (node.children ?? []).reduce((sum, child) => sum + countHitNodes(child), 0)
}

function renderContextLine(text) {
  const match = CONTEXT_LINE_PATTERN.exec(text)
  if (!match) {
    return text
  }
  return `    r${match[1]}${match[2] !== undefined ? ` | ${match[2]}` : ''}`
}

function renderNode(node, allKeywords, output) {
  if (node.type === 'hit') {
    const keywordLabel = node.keywords.join('+')
    const codeText = node.code === null ? '' : ` | ${clipHitLineCode(node.code, [...node.keywords, ...allKeywords])}`
    output.push(`  ${keywordLabel}: r${node.loc}${codeText}`)
    for (const child of node.children ?? []) {
      output.push(renderContextLine(child.text))
    }
    return
  }
  if (node.fileHeader) {
    output.push(`L1 ${node.fileHeader.path} (${node.fileHeader.size} · 命中${countHitNodes(node)}行)`)
  } else {
    const level = Math.max(2, Math.round(node.indent / 2) + 1)
    output.push(`L${level} ${node.text.trim()}`)
  }
  for (const child of node.children) {
    renderNode(child, allKeywords, output)
  }
}

function buildMainTree(lines, broadWords) {
  const roots = []
  const stack = []
  let lastHit = null
  for (const rawLine of lines) {
    if (!rawLine.trim()) {
      continue
    }
    const indent = rawLine.length - rawLine.trimStart().length
    if (lastHit && CONTEXT_PATTERN.test(rawLine)) {
      lastHit.children.push({ type: 'raw', text: rawLine })
      continue
    }
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
      stack.pop()
    }
    const parent = stack.length > 0 ? stack[stack.length - 1] : null
    const hitMatch = HIT_PATTERN.exec(rawLine)
    let node
    if (hitMatch && !rawLine.trim().startsWith('#')) {
      node = parseHitLine(rawLine, hitMatch)
      lastHit = node
    } else {
      const headerMatch = indent === 0 ? FILE_HEADER_PATTERN.exec(rawLine) : null
      node = {
        type: 'header',
        indent,
        text: rawLine,
        fileHeader: headerMatch
          ? { path: headerMatch[1], size: headerMatch[2] }
          : null,
        children: []
      }
      lastHit = null
    }
    if (parent) {
      parent.children.push(node)
    } else {
      roots.push(node)
    }
    if (node.type === 'header') {
      stack.push(node)
    }
  }
  const keptRoots = roots.filter((root) => filterNode(root, broadWords))
  // 同一符号下的命中行先合并同关键词/同行
  const mergeChildren = (node) => {
    if (!node.children || node.children.length === 0) {
      return
    }
    const merged = []
    for (const child of node.children) {
      if (child.type === 'hit') {
        merged.push(child)
      } else {
        mergeChildren(child)
        merged.push(child)
      }
    }
    let index = 0
    while (index < merged.length) {
      if (merged[index].type !== 'hit') {
        index++
        continue
      }
      const run = []
      while (index < merged.length && merged[index].type === 'hit') {
        run.push(merged[index])
        index++
      }
      const kept = mergeHitNodes(run)
      merged.splice(index - run.length, run.length, ...kept)
      index = index - run.length + kept.length
    }
    node.children = merged
  }
  for (const root of keptRoots) {
    mergeChildren(root)
  }
  return keptRoots
}

function addBroadSingleLineContent(lines, root, keywords) {
  const output = []
  let currentKeyword = ''
  for (const line of lines) {
    const group = BROAD_GROUP_PATTERN.exec(line)
    if (group) {
      currentKeyword = group[1].trim()
      output.push(line)
      continue
    }
    const entry = BROAD_ENTRY_PATTERN.exec(line)
    if (entry) {
      const pathText = entry[2].trim()
      const rawLoc = entry[3].trim()
      const locText = rawLoc.replace(BROAD_LOC_PATTERN, 'r$1')
      const single = BROAD_SINGLE_LINE_PATTERN.exec(rawLoc)
      if (single && currentKeyword && Number(entry[4]) === 1 && root) {
        try {
          const raw = readFileSync(join(root, pathText), 'utf8')
          const contentLines = raw.replace(/^\uFEFF/, '').split(/\r?\n/)
          const codeLine = contentLines[Number(single[1]) - 1]
          if (codeLine !== undefined) {
            const clipped = clipHitLineCode(codeLine, [currentKeyword, ...keywords])
            output.push(`${entry[1]}- ${pathText}：${locText}（1 行）${entry[5]} | ${clipped}`)
            continue
          }
        } catch {
          // 文件读取失败时保持原样
        }
      }
      output.push(`${entry[1]}- ${pathText}：${locText}（${entry[4]} 行）${entry[5]}`)
      continue
    }
    output.push(line)
  }
  return output
}

function readCachedFileLines(root, path, cache) {
  if (!root || !path) {
    return null
  }
  if (cache.has(path)) {
    return cache.get(path)
  }
  try {
    const raw = readFileSync(join(root, path), 'utf8')
    const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/)
    cache.set(path, lines)
    return lines
  } catch {
    cache.set(path, null)
    return null
  }
}

/** 主区域中只对应单个行号的命中行，若 core 未给正文则从源码补上。 */
function fillSingleLineHitContent(nodes, root, keywords, filePath, cache) {
  for (const node of nodes) {
    const currentPath = node.fileHeader?.path ?? filePath
    if (node.type === 'hit') {
      if (!node.code) {
        const single = SINGLE_LINE_PATTERN.exec(node.loc)
        if (single) {
          const codeLine = readCachedFileLines(root, currentPath, cache)?.[Number(single[1]) - 1]
          if (codeLine !== undefined) {
            node.code = clipHitLineCode(codeLine, [...node.keywords, ...keywords])
          }
        }
      }
    } else {
      fillSingleLineHitContent(node.children ?? [], root, keywords, currentPath, cache)
    }
  }
}

/**
 * 后处理 core 的分级扫描内容：
 * - 去掉重复的 "## 扫描结果" 标题
 * - 同一行命中多个关键词合并为一行并保留代码
 * - 泛词移出主区域；泛词区里单行命中补上行内容
 * - 主区域里单独一行的命中补上行内容
 * - 命中行过长时只保留关键词附近窗口
 * - 文件头 "(13KB · 5 行)" 改为 "(13KB · 命中5行)"
 * - 骨架顶头写作 L1 文件层 + L2/L3 符号层级，所有行号统一用 r 前缀（命中/上下文/泛词区）
 */
export function formatCoreScanContent(content, { root = null, keywords = [], stripHeading = true } = {}) {
  const rawLines = String(content ?? '').split('\n')
  const statLine = rawLines.find((line) => /^关键词（\d+ 个）：/.test(line)) ?? ''
  const broadWords = parseBroadWords(statLine)
  const broadIndex = rawLines.findIndex((line) => /^##\s*泛词命中/.test(line))
  const headingIndex = rawLines.findIndex((line) => /^##\s*扫描结果/.test(line))
  const bodyStart = headingIndex >= 0 ? headingIndex + 1 : 0
  const mainEnd = broadIndex >= 0 ? broadIndex : rawLines.length
  const mainLines = rawLines.slice(bodyStart, mainEnd)
  const broadLines = broadIndex >= 0 ? rawLines.slice(broadIndex) : []
  const statLineIndex = rawLines.indexOf(statLine)

  const tree = buildMainTree(mainLines, broadWords)
  fillSingleLineHitContent(tree, root, keywords, null, new Map())
  const output = []
  for (const node of tree) {
    renderNode(node, keywords, output)
  }
  const broadOutput = broadLines.length > 0 ? addBroadSingleLineContent(broadLines, root, keywords) : []

  const result = []
  if (!stripHeading && headingIndex >= 0) {
    result.push(rawLines[headingIndex])
  }
  if (statLine) {
    result.push(statLine)
  }
  if (output.length > 0) {
    if (result.length > 0) {
      result.push('')
    }
    result.push(...output)
  }
  if (broadOutput.length > 0) {
    result.push('')
    result.push(...broadOutput)
  }
  return result.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

export function formatReportMeta({ lines, tokens, truncated = false }) {
  return `（共 ${lines} 行 / ~${tokens} tokens${truncated ? '，已按预算截断' : '，未截断'}）`
}
