import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { optBool, optNumber, optString, parseKeywordsInput } from './args.mjs'
import { collectProjectOverview, requestAuxScanDecision } from './aux-ai.mjs'
import { prepareOutlineContext } from './parser.mjs'
import { debug } from './debug.mjs'
import { describeFilters, loadOrCreateFilters, makeFilterMatcher } from './filters.mjs'
import {
  buildOutline,
  findSmallestSymbolAtLine
} from './outline.mjs'
import { mergeRanges } from './range.mjs'
import { searchInFiles, walkForPathFilter, walkProjectFiles } from './search.mjs'
import { assertValidRegexKeywords, collectCoreIgnorePaths, runCoreTierScan } from './core-tier.mjs'
import { splitLines } from './fs-utils.mjs'
import { LONG_LINE_HINT, hasLongLineMarker, truncateLongLine } from './long-line.mjs'
import {
  clipHitLineCode,
  estimateTokens,
  formatCoreScanContent,
  formatReportMeta
} from './scan-format.mjs'

export const SCAN_NOTICE = '【辅助扫描·只读事实，非结论；路径与行号以源码为准】'

const SYMBOL_KIND_LABEL = {
  class: '类',
  method: '方法',
  function: '函数',
  field: '常量',
  property: '属性',
  section: '章节'
}

function buildFileBlocks(file, keywords, options, outlineContext) {
  const rawContent = readFileSync(file.abs, 'utf8')
  const content = rawContent.startsWith('\uFEFF') ? rawContent.slice(1) : rawContent
  const lines = splitLines(content)
  const totalLines = lines.length
  const tree = buildOutline(file.path, content, { treeSitter: outlineContext?.treeSitter })
  const contextLines = options.contextLines

  const keywordsByLine = new Map()
  for (const hit of file.hits) {
    const list = keywordsByLine.get(hit.line) ?? []
    if (hit.keyword && !list.includes(hit.keyword)) {
      list.push(hit.keyword)
    }
    keywordsByLine.set(hit.line, list)
  }
  const hitsBySymbol = new Map()
  const fileLevel = []
  for (const hit of file.hits) {
    const symbol = findSmallestSymbolAtLine(tree, hit.line)
    const symbolStart = symbol ? symbol.start : 1
    const symbolEnd = symbol ? symbol.end : totalLines
    const start = Math.max(1, Math.max(symbolStart, hit.line - contextLines))
    const end = Math.min(totalLines, Math.min(symbolEnd, hit.line + contextLines))
    const entry = { start, end }
    if (symbol) {
      if (!hitsBySymbol.has(symbol)) {
        hitsBySymbol.set(symbol, [])
      }
      hitsBySymbol.get(symbol).push(entry)
    } else {
      fileLevel.push(entry)
    }
  }

  const renderSet = new Set()
  for (const symbol of hitsBySymbol.keys()) {
    let node = symbol
    while (node) {
      renderSet.add(node)
      node = node.parent
    }
  }

  const out = []
  const emitted = new Set()
  const emitLines = (entries, indent) => {
    if (entries.length === 0) {
      return []
    }
    const intervals = mergeRanges(entries, { mergeAdjacent: true })
    const printed = []
    for (const range of intervals) {
      for (let line = range.start; line <= Math.min(range.end, totalLines); line++) {
        if (emitted.has(line)) {
          continue
        }
        emitted.add(line)
        out.push(`${indent}r${line} | ${clipHitLineCode(truncateLongLine(lines[line - 1] ?? '', keywordsByLine.get(line) ?? []), keywordsByLine.get(line) ?? [])}`)
        printed.push(line)
      }
    }
    return printed
  }

  const renderSymbol = (node, depth) => {
    if (!renderSet.has(node)) {
      return
    }
    const kind = SYMBOL_KIND_LABEL[node.kind] ?? node.kind
    out.push(`L${depth + 2} ${kind} ${node.name} [${node.start},${node.end}]`)
    emitLines(hitsBySymbol.get(node) ?? [], '  ')
    for (const child of [...node.children].sort((a, b) => a.start - b.start)) {
      renderSymbol(child, depth + 1)
    }
  }

  for (const root of [...tree.roots].sort((a, b) => a.start - b.start)) {
    renderSymbol(root, 0)
  }
  if (fileLevel.length > 0) {
    const before = out.length
    const printed = emitLines(fileLevel, '  ')
    if (printed.length > 0) {
      out.splice(before, 0, 'L2 （文件级）')
    }
  }

  return {
    path: file.path,
    blocks: out,
    engine: tree.engine,
    symbolCount: tree.flat.length
  }
}

function renderCoreScanReport(result, { root, keywords, scopeLabel, filters, maxLines, maxTokens, maxChars, scannedFiles, verbose }) {
  if (result.hitCount === 0 || !result.content) {
    const lines = [
      SCAN_NOTICE,
      `关键词：${keywords.join(', ')}`,
      `范围：${scopeLabel}`,
      `扫描 ${scannedFiles ?? 0} 个文件，0 处命中。`
    ]
    if (verbose) {
      lines.push(`忽略目录：${describeFilters(filters)}`)
    }
    return lines.join('\n')
  }
  const lines = []
  let chars = 0
  let tokens = 0
  let truncated = false
  const push = (line = '') => {
    const lineTokens = estimateTokens(line)
    if (
      lines.length >= maxLines ||
      tokens + lineTokens > maxTokens ||
      chars + line.length + 1 > maxChars
    ) {
      truncated = true
      return false
    }
    lines.push(line)
    chars += line.length + 1
    tokens += lineTokens
    return true
  }
  push(SCAN_NOTICE)
  push(`关键词：${keywords.join(', ')}`)
  push(`范围：${scopeLabel}`)
  push(`命中：${result.hitCount} 处 / ${result.fileCount} 个文件`)
  if (verbose) {
    push(`忽略目录：${describeFilters(filters)}`)
  }
  push('')
  const content = formatCoreScanContent(result.content, { root, keywords })
  for (const line of content.split('\n')) {
    if (!push(line)) {
      break
    }
  }
  if (result.longLineTruncated || lines.some(hasLongLineMarker)) {
    lines.push(`（${LONG_LINE_HINT}）`)
  }
  const bodyLineCount = lines.length
  if (truncated) {
    lines.push('（报告已按预算截断：可缩小关键词或 --path；需要正文请用 read/search）')
  }
  lines.push(formatReportMeta({ lines: bodyLineCount, tokens, truncated }))
  debug('scan', 'report rendered in memory', {
    lines: lines.length,
    chars,
    tokens,
    truncated,
    engine: 'core',
    tier: result.tier?.tier
  })
  return lines.join('\n')
}

export async function runScan(root, options) {
  const filters = loadOrCreateFilters(root, {
    refresh: optBool(options, 'refreshFilters', false),
    write: options.noFiltersWrite !== true,
    debug
  })
  const matcher = makeFilterMatcher(filters)
  let keywords = []
  const providedKeywords = options.keywords !== undefined ? parseKeywordsInput(options.keywords) : []
  if (providedKeywords.length > 0) {
    keywords = providedKeywords
    debug('scan', 'using provided keywords', keywords)
  } else {
    const decision = await requestAuxScanDecision(root, {
      matcher,
      query: optString(options, 'query', undefined),
      overview: collectProjectOverview(root, matcher)
    })
    debug('scan', 'aux decision', decision)
    if (decision.needScan === false) {
      return [SCAN_NOTICE, '辅助 AI 判断当前需求不需要本地扫描。'].join('\n')
    }
    keywords = decision.keywords
  }

  const contextLines = optNumber(options, 'contextLines', 1, { min: 0, max: 3 })
  const maxHits = optNumber(options, 'maxHits', 400, { min: 1, max: 2000 })
  const includeIgnored = optBool(options, 'includeIgnored', false)
  const maxLines = optNumber(options, 'maxLines', 200, { min: 20, max: 5000 })
  const maxTokens = optNumber(options, 'maxTokens', 6000, { min: 1000, max: 200000 })
  const maxChars = options.maxChars !== undefined
    ? optNumber(options, 'maxChars', Infinity, { min: 256, max: 2000000 })
    : Infinity
  const verbose = optBool(options, 'verbose', false)
  const regex = optBool(options, 'regex', false)
  const caseSensitive = optBool(options, 'caseSensitive', false)
  const scope = options.path ? optString(options, 'path') : ''
  assertValidRegexKeywords(keywords, regex)
  const coreResult = await runCoreTierScan({
    root,
    keywords,
    scope,
    regex,
    caseSensitive,
    expand: 'auto',
    contextLines,
    ignorePaths: collectCoreIgnorePaths(filters)
  })
  if (coreResult.ok) {
    let scannedFiles = null
    if (coreResult.hitCount === 0) {
      const counted = options.path
        ? walkForPathFilter(root, matcher, scope, { includeIgnored })
        : walkProjectFiles(root, matcher, { includeIgnored })
      scannedFiles = counted.files.length
    }
    return renderCoreScanReport(coreResult, {
      root,
      keywords,
      scopeLabel: scope || '.',
      filters,
      maxLines,
      maxTokens,
      maxChars,
      scannedFiles,
      verbose
    })
  }
  if (coreResult.reason !== 'disabled') {
    debug('scan', 'core tiered scan unavailable, fallback to built-in renderer', {
      reason: coreResult.reason
    })
  }
  let walked
  if (options.path) {
    walked = walkForPathFilter(root, matcher, optString(options, 'path'), { includeIgnored })
  } else {
    walked = walkProjectFiles(root, matcher, { includeIgnored })
  }
  debug('scan', 'files walked', { files: walked.files.length, truncated: walked.truncated })
  const searchResult = searchInFiles(root, walked.files, keywords, {
    maxHits,
    regex: optBool(options, 'regex', false),
    caseSensitive: optBool(options, 'caseSensitive', false)
  })
  if (walked.truncated) {
    searchResult.truncated = true
  }
  debug('scan', 'local search finished', {
    filesWithHits: searchResult.files.length,
    totalHits: searchResult.totalHits,
    truncated: searchResult.truncated
  })

  const extensions = [...new Set(searchResult.files.map((file) => extname(file.path).toLowerCase()))]
  const outlineContext = extensions.length > 0
    ? await prepareOutlineContext(root, { extensions })
    : null
  debug('scan', 'outline context ready', {
    source: outlineContext?.source ?? 'none',
    extensions
  })

  const fileBlocks = []
  for (const file of searchResult.files) {
    const built = buildFileBlocks(file, keywords, { contextLines }, outlineContext)
    debug('scan', 'file report built', {
      path: file.path,
      hits: file.hits.length,
      ranges: built.blocks.length,
      outlineEngine: built.engine,
      symbols: built.symbolCount
    })
    fileBlocks.push({ file, ...built })
  }

  if (searchResult.totalHits === 0) {
    const lines = [
      SCAN_NOTICE,
      `关键词：${keywords.join(', ')}`,
      `范围：${options.path ? optString(options, 'path') : '.'}`,
      `扫描 ${searchResult.scannedFiles} 个文件，0 处命中。`
    ]
    if (verbose) {
      lines.push(`忽略目录：${describeFilters(filters)}`)
    }
    return lines.join('\n')
  }

  const lines = []
  let chars = 0
  let tokens = 0
  let truncated = false
  const push = (line = '') => {
    const lineTokens = estimateTokens(line)
    if (
      lines.length >= maxLines ||
      tokens + lineTokens > maxTokens ||
      chars + line.length + 1 > maxChars
    ) {
      truncated = true
      return false
    }
    lines.push(line)
    chars += line.length + 1
    tokens += lineTokens
    return true
  }
  push(SCAN_NOTICE)
  push(`关键词：${keywords.join(', ')}`)
  push(`范围：${options.path ? optString(options, 'path') : '.'}`)
  push(`命中：${searchResult.totalHits} 处 / ${searchResult.files.length} 个文件（扫描 ${searchResult.scannedFiles} 个文件）`)
  if (verbose) {
    push(`忽略目录：${describeFilters(filters)}`)
  }
  push('')
  for (const item of fileBlocks) {
    if (truncated) {
      break
    }
    if (!push(`L1 ${item.path}`)) {
      break
    }
    for (const block of item.blocks) {
      if (!push(block)) {
        break
      }
    }
  }
  const longLineTruncated = fileBlocks.some((item) => item.blocks.some(hasLongLineMarker))
  if (searchResult.truncated) {
    truncated = true
  }
  if (longLineTruncated) {
    lines.push(`（${LONG_LINE_HINT}）`)
  }
  const bodyLineCount = lines.length
  if (truncated) {
    lines.push('（报告已按预算截断：可缩小关键词或 --path；需要正文请用 read/search）')
  }
  lines.push(formatReportMeta({ lines: bodyLineCount, tokens, truncated }))
  debug('scan', 'report rendered in memory', {
    lines: lines.length,
    chars,
    tokens,
    truncated
  })
  return lines.join('\n')
}
