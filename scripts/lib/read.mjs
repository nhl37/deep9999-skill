import { readFileSync, statSync } from 'node:fs'
import { extname } from 'node:path'
import { optBool, optNumber, optString } from './args.mjs'
import { prepareOutlineContext } from './parser.mjs'
import { debug } from './debug.mjs'
import { runCoreRangeExpand } from './core-tier.mjs'
import { fileHash, resolveInsideRoot, splitLines } from './fs-utils.mjs'
import { saveLedger, loadLedger, resetLedgerEntryIfChanged } from './ledger.mjs'
import {
  buildOutline,
  findSmallestSymbolAtLine,
  formatOutlineNode,
  isWholeFileSymbolRef,
  renderOutline,
  resolveSymbolRef
} from './outline.mjs'
import {
  formatDisplayRange,
  formatRangeMark,
  intersectRanges,
  isRangeCovered,
  mergeRanges
} from './range.mjs'
import { LONG_LINE_HEAD, LONG_LINE_TAIL, isLongLine, truncateLongLine } from './long-line.mjs'
import { buildCallChain } from './call-chain.mjs'

function limitTextLines(text, maxLines, note) {
  const lines = text.split('\n')
  if (lines.length <= maxLines) {
    return { text, truncated: false }
  }
  const shown = lines.slice(0, maxLines)
  shown.push(note)
  return { text: shown.join('\n'), truncated: true }
}

/**
 * --line 支持单值、逗号分隔（离散行）、区间（30-55 / 30..55 / 30~55）、JSON 数组与重复传参。
 * 返回按起点排序并合并相邻/重叠后的 [{ start, end }]；区间终点在行模式中按文件总行数裁剪。
 */
function parseLineList(raw) {
  if (raw === true || raw === null || raw === undefined) {
    throw new Error('参数 --line 需要一个行号或行号列表')
  }
  const values = Array.isArray(raw) ? raw : [raw]
  const ranges = []
  for (const item of values) {
    const text = String(item).trim()
    if (!text) {
      continue
    }
    let parts
    if (text.startsWith('[')) {
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch (error) {
        throw new Error(`--line JSON 解析失败：${error.message}`)
      }
      if (!Array.isArray(parsed)) {
        throw new Error('--line 需要行号数组或逗号分隔的行号')
      }
      parts = parsed
    } else {
      parts = text.split(/[,，\s]+/)
    }
    for (const part of parts) {
      const token = String(part).trim()
      if (!token) {
        continue
      }
      const rangeMatch = /^(\d+)\s*(?:-|\.\.|~|～|–|—)\s*(\d+)$/.exec(token)
      if (rangeMatch) {
        const first = Number(rangeMatch[1])
        const second = Number(rangeMatch[2])
        if (first < 1 || second < 1) {
          throw new Error(`--line 不是合法行号：${part}`)
        }
        ranges.push({ start: Math.min(first, second), end: Math.max(first, second) })
        continue
      }
      const value = Number(token)
      if (!Number.isInteger(value) || value < 1) {
        throw new Error(`--line 不是合法行号：${part}`)
      }
      ranges.push({ start: value, end: value })
    }
  }
  if (ranges.length === 0) {
    throw new Error('--line 行号不能为空')
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged = []
  for (const range of ranges) {
    const last = merged[merged.length - 1]
    if (last && range.start <= last.end + 1) {
      last.end = Math.max(last.end, range.end)
    } else {
      merged.push({ ...range })
    }
  }
  return merged
}

function renderSkeleton(tree, content) {
  const lines = []
  lines.push(`L1 ${tree.path}（共 ${tree.totalLines} 行；骨架来源：${tree.engine}）`)
  if (tree.flat.length === 0) {
    lines.push(`（未解析到符号；可用 --whole 或 --symbol '$file$[s,e]' 读取正文）`)
    return lines.join('\n')
  }
  let truncatedLongLines = 0
  const contentLines = splitLines(content)
  const importLines = []
  for (let index = 0; index < Math.min(contentLines.length, 40); index++) {
    const line = contentLines[index]
    if (/^\s*(?:import|from|using|package)\b/.test(line)) {
      importLines.push({ text: line, index })
      if (importLines.length >= 15) {
        break
      }
    }
  }
  const showLine = (raw, max = 180) => {
    const clean = String(raw ?? '').trim()
    if (!clean) {
      return ''
    }
    if (isLongLine(String(raw ?? ''))) {
      truncatedLongLines++
      return truncateLongLine(String(raw ?? ''))
    }
    return clean.slice(0, max)
  }
  if (importLines.length > 0) {
    lines.push('导入：')
    for (const item of importLines) {
      lines.push(`  ${showLine(item.text)}`)
    }
  }
  lines.push('骨架：')
  for (const node of tree.flat) {
    lines.push(formatOutlineNode(node))
    const rawLine = contentLines[node.start - 1] ?? ''
    if (rawLine.trim()) {
      lines.push(`  ${showLine(rawLine)}`)
    }
    if (node.end > node.start) {
      lines.push('  ...')
    }
  }
  if (truncatedLongLines > 0) {
    lines.push(
      `提示：${truncatedLongLines} 行超长行已截断（仅显示前 ${LONG_LINE_HEAD} / 后 ${LONG_LINE_TAIL} 字符）；完整内容请把前 ${LONG_LINE_HEAD} 字符和后 ${LONG_LINE_TAIL} 字符分别填入 read_long_line --path ${tree.path} --start <start> --end <end>`
    )
  }
  return lines.join('\n')
}


function wholeFileRangeHint(ref, tree) {
  const raw = String(process.env.DEEP9999_SKILL_READ_HINT ?? '').trim().toLowerCase()
  if (!ref || ['0', 'false', 'off', 'no'].includes(raw) || !tree || tree.flat.length === 0) {
    return ''
  }
  return `提示：发现 ${ref} 参数；建议改用具体 "symbol[起,止]" 参数.`
}

function maskFromRanges(ranges, totalLines) {
  const mask = new Uint8Array(totalLines + 2)
  for (const range of ranges) {
    const start = Math.max(1, range.start)
    const end = Math.min(totalLines, range.end)
    for (let line = start; line <= end; line++) {
      mask[line] = 1
    }
  }
  return mask
}

function maskToRanges(mask, totalLines) {
  const ranges = []
  let start = 0
  for (let line = 1; line <= totalLines + 1; line++) {
    if (mask[line] && !start) {
      start = line
    } else if (!mask[line] && start) {
      ranges.push({ start, end: line - 1 })
      start = 0
    }
  }
  return ranges
}

function rangeDisplayChars(range, lines) {
  let chars = 0
  for (let line = range.start; line <= range.end; line++) {
    chars += truncateLongLine(lines[line - 1] ?? '').length
  }
  return chars
}

function renderFocusedTree({ tree, contentLines, focusMask, withSignature }) {
  const totalLines = tree.totalLines
  const prefix = new Uint32Array(totalLines + 2)
  for (let line = 1; line <= totalLines; line++) {
    prefix[line] = prefix[line - 1] + focusMask[line]
  }
  const hasFocus = (start, end) => {
    const from = Math.max(1, start)
    const to = Math.min(totalLines, end)
    return to >= from && prefix[to] - prefix[from - 1] > 0
  }

  const out = []
  const emittedMask = new Uint8Array(totalLines + 2)
  let truncatedLongLines = 0
  let bodyLines = 0
  let bodyChars = 0
  let cursor = 1

  const showCollapsedLine = (raw, max = 180) => {
    const text = String(raw ?? '')
    if (isLongLine(text)) {
      truncatedLongLines++
      return truncateLongLine(text)
    }
    return text.trim().slice(0, max)
  }
  const emitFocus = (from, to, indent) => {
    const start = Math.max(cursor, from, 1)
    const end = Math.min(to, totalLines)
    for (let line = start; line <= end; line++) {
      if (!focusMask[line] || emittedMask[line]) continue
      emittedMask[line] = 1
      const raw = contentLines[line - 1] ?? ''
      const text = isLongLine(raw) ? truncateLongLine(raw) : raw
      if (text !== raw) truncatedLongLines++
      bodyLines++
      bodyChars += text.length
      out.push(`${indent}r${line} | ${text}`)
    }
    cursor = Math.max(cursor, end + 1)
  }
  const renderHeader = (node) => formatOutlineNode(node)
  const walk = (nodes, indent) => {
    for (const node of nodes) {
      emitFocus(cursor, node.start - 1, indent)
      out.push(renderHeader(node))
      const expanded = hasFocus(node.start, node.end)
      if (!expanded && !withSignature) {
        const rawLine = contentLines[node.start - 1] ?? ''
        if (rawLine.trim()) {
          out.push(`${indent}  ${showCollapsedLine(rawLine)}`)
        }
        if (node.end > node.start) {
          out.push(`${indent}  ...`)
        }
      }
      cursor = Math.max(cursor, node.start)
      const childIndent = `${indent}  `
      if (node.children.length > 0) {
        walk(node.children, childIndent)
      }
      emitFocus(cursor, node.end, childIndent)
      cursor = Math.max(cursor, node.end + 1)
    }
  }
  if (tree.roots.length > 0) {
    walk(tree.roots, '')
    emitFocus(cursor, totalLines, '')
  } else {
    emitFocus(1, totalLines, '')
  }
  return {
    text: out.join('\n'),
    ranges: maskToRanges(emittedMask, totalLines),
    bodyLines,
    bodyChars,
    truncatedLongLines
  }
}

function outputRangeBlock(rel, range, lines, totalLines, symbolPath, notice, fullLines = false) {
  const body = []
  let chars = 0
  let truncatedLines = 0
  for (let lineNo = range.start; lineNo <= range.end; lineNo++) {
    const raw = lines[lineNo - 1] ?? ''
    const text = fullLines ? raw : truncateLongLine(raw)
    if (!fullLines && text !== raw) {
      truncatedLines++
    }
    chars += text.length
    body.push(`${lineNo} | ${text}`)
  }
  const lineCount = range.end - range.start + 1
  const meta = [
    `共 ${totalLines} 行`,
    symbolPath ? `符号：${symbolPath}` : '',
    fullLines ? '完整行' : '',
    `本次 ${lineCount} 行 / ${chars} 字符`
  ].filter(Boolean)
  const out = []
  if (notice) {
    out.push(`提示：${notice}`)
  }
  if (truncatedLines > 0) {
    out.push(
      `提示：${truncatedLines} 行超长行已截断（仅显示前 ${LONG_LINE_HEAD} / 后 ${LONG_LINE_TAIL} 字符）；完整内容请把前 ${LONG_LINE_HEAD} 字符和后 ${LONG_LINE_TAIL} 字符分别填入 read_long_line --path ${rel} --start <start> --end <end>`
    )
  }
  out.push(`文件：${rel} ${formatRangeMark(range.start, range.end)}（${meta.join('；')}）`)
  out.push(...body)
  return out.join('\n')
}

function parseSymbolList(raw) {
  const text = String(raw ?? '').trim()
  const headerSymbol = text.match(/符号：\s*([^；)）]+)/)
  const body = headerSymbol ? headerSymbol[1].trim() : text
  const refs = []
  let start = 0
  let bracketDepth = 0
  for (let index = 0; index <= body.length; index++) {
    const char = body[index]
    if (char === '[') {
      bracketDepth++
    } else if (char === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1)
    } else if ((index === body.length || char === ',' || char === '，' || char === '\n') && bracketDepth === 0) {
      const ref = body.slice(start, index).trim()
      if (ref && !refs.includes(ref)) {
        refs.push(ref)
      }
      start = index + 1
    }
  }
  if (refs.length === 0) {
    throw new Error('symbol 不能为空；请指定具体符号，整读可用 --whole')
  }
  return refs
}

const ATTACHED_RANGE_PATTERN = /^(.*?)(?<!\s)\[\s*(\d+)\s*(?:[-~]|[,，])\s*(\d+)\s*\]$/

/** 解析紧贴符号的范围切片，如 logout[1-40] / $file$[30,50]；与粘贴用的 "函数 foo [3,6]" 区分。 */
function parseAttachedRange(ref) {
  const matched = ATTACHED_RANGE_PATTERN.exec(ref)
  if (!matched) {
    return { symbol: ref, slice: null }
  }
  const start = Number(matched[2])
  const end = Number(matched[3])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
    throw new Error(`range 不合法：${matched[0]}`)
  }
  return { symbol: matched[1], slice: { start, end } }
}

function clampRange(range, totalLines, warnings) {
  const start = Math.max(1, range.start)
  const end = Math.min(totalLines, range.end)
  if (start > end) {
    warnings.push(
      `范围「${formatDisplayRange(range.start, range.end)}」完全超出文件（共 ${totalLines} 行），已忽略`
    )
    return null
  }
  if (start !== range.start || end !== range.end) {
    warnings.push(
      `范围「${formatDisplayRange(range.start, range.end)}」超出文件（共 ${totalLines} 行），已截断为 ${formatDisplayRange(start, end)}`
    )
  }
  return { start, end }
}

function combineSymbolPaths(a, b) {
  if (!a) return b
  if (!b || a === b) return a
  return `${a}, ${b}`
}

function mergeSymbolBlocks(blocks) {
  const sorted = [...blocks].sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end)
  const merged = []
  for (const block of sorted) {
    const last = merged[merged.length - 1]
    if (last && block.range.start <= last.range.end + 1) {
      last.range.end = Math.max(last.range.end, block.range.end)
      last.symbolPath = combineSymbolPaths(last.symbolPath, block.symbolPath)
    } else {
      merged.push({ range: { ...block.range }, symbolPath: block.symbolPath })
    }
  }
  return merged
}

async function prepareContextFor(rel, root, options) {
  return prepareOutlineContext(root, { extensions: [extname(rel).toLowerCase()] })
}

export async function runRead(root, options) {
  const inputPath = optString(options, 'path')
  const resolved = resolveInsideRoot(root, inputPath, { mustExist: true })
  const rel = resolved.rel
  const stat = statSync(resolved.abs)
  if (!stat.isFile()) {
    throw new Error(`--path 必须指向文件：${inputPath}`)
  }
  const raw = readFileSync(resolved.abs, 'utf8')
  const bom = raw.startsWith('\uFEFF')
  const content = bom ? raw.slice(1) : raw
  const hash = fileHash(raw)
  const lines = splitLines(content)
  const totalLines = lines.length

  const modeOutline = optBool(options, 'outline', false)
  const modeSkeleton = optBool(options, 'skeleton', false)
  const modeWhole = optBool(options, 'whole', false)
  const symbolArg = options.symbol !== undefined ? optString(options, 'symbol') : null
  const lineList = options.line !== undefined ? parseLineList(options.line) : null
  const expandArg = optNumber(options, 'expand', 0, { min: 0, max: 500 })
  const chainArg = optBool(options, 'chain', true)
  const fresh = optBool(options, 'fresh', false)
  const budgetExplicit = options.maxLines !== undefined || options.maxTokens !== undefined || options.maxChars !== undefined
  const maxLines = budgetExplicit
    ? optNumber(options, 'maxLines', 5000, { min: 1, max: 5000 })
    : Infinity
  const maxTokens = budgetExplicit
    ? optNumber(options, 'maxTokens', 200000, { min: 100, max: 200000 })
    : Infinity
  const maxChars = budgetExplicit
    ? Math.min(
      optNumber(options, 'maxChars', 2000000, { min: 100, max: 2000000 }),
      maxTokens * 4
    )
    : Infinity

  if (modeOutline && modeSkeleton) {
    throw new Error('--outline 与 --skeleton 不能同时使用')
  }
  if (modeWhole && (modeOutline || modeSkeleton || symbolArg)) {
    throw new Error('--whole 不能与 --outline / --skeleton / --symbol 同时使用')
  }
  if (lineList !== null && (modeOutline || modeSkeleton || modeWhole || symbolArg)) {
    throw new Error('--line 不能与 --outline / --skeleton / --whole / --symbol 同时使用')
  }
  if (!modeOutline && !modeSkeleton && !modeWhole && !symbolArg && lineList === null) {
    throw new Error('需要指定 --outline / --skeleton / --symbol / --whole 之一')
  }

  const focusTreeMode = Boolean((modeOutline || modeSkeleton) && symbolArg)
  const ledger = loadLedger(root)
  let entry = resetLedgerEntryIfChanged(ledger, rel, hash)
  let ledgerDirty = false
  if (entry === null) {
    ledgerDirty = true
  }

  const prepareOpts = {
    ...options,
    root,
    confirmDownload: optBool(options, 'confirmDownload', false),
    noDownload: optBool(options, 'noDownload', false)
  }

  if (lineList !== null) {
    const overflow = lineList.filter((spec) => spec.start > totalLines)
    if (overflow.length > 0) {
      const labels = overflow.map((spec) => (spec.start === spec.end ? `${spec.start}` : `${spec.start}-${spec.end}`))
      throw new Error(`--line ${labels.join(',')} 超出文件范围（共 ${totalLines} 行）`)
    }
    const ctx = await prepareContextFor(rel, root, prepareOpts)
    const tree = buildOutline(rel, content, { treeSitter: ctx.treeSitter })
    const groups = new Map()
    for (const spec of lineList) {
      const endLine = Math.min(spec.end, totalLines)
      for (let line = spec.start; line <= endLine; line++) {
        const node = findSmallestSymbolAtLine(tree, line)
        const windowRange = {
          start: Math.max(1, line - expandArg),
          end: Math.min(Math.max(1, totalLines), line + expandArg)
        }
        const range = node
          ? intersectRanges({ start: node.start, end: node.end }, windowRange) ?? windowRange
          : windowRange
        const key = node ? `${node.start}:${node.path}` : '$file$'
        if (!groups.has(key)) {
          groups.set(key, { node, symbol: node ? node.path : '$file$', lines: [], ranges: [] })
        }
        const group = groups.get(key)
        group.lines.push(line)
        group.ranges.push(range)
      }
    }
    const ordered = [...groups.values()].sort((a, b) => a.ranges[0].start - b.ranges[0].start)
    const multi = ordered.length > 1
    const blocks = []
    if (ctx.notice) {
      blocks.push(`提示：${ctx.notice}`)
    }
    let truncatedLines = 0
    const usedRanges = []
    for (const group of ordered) {
      const merged = mergeRanges(group.ranges, { mergeAdjacent: true })
      usedRanges.push(...merged)
      for (const range of merged) {
        const body = []
        let chars = 0
        for (let lineNo = range.start; lineNo <= range.end; lineNo++) {
          const raw = lines[lineNo - 1] ?? ''
          const text = truncateLongLine(raw)
          if (text !== raw) {
            truncatedLines++
          }
          chars += text.length
          body.push(`${lineNo} | ${text}`)
        }
        blocks.push(
          `${rel} ${group.symbol}[${range.start},${range.end}]（共 ${totalLines} 行；本次 ${range.end - range.start + 1} 行 / ${chars} 字符）`
        )
        blocks.push(body.join('\n'))
      }
      if (!chainArg) {
        continue
      }
      if (!group.node) {
        blocks.push(
          multi
            ? `调用方:（第 ${group.lines.join(',')} 行不在任何符号内）：未追踪调用方`
            : '调用方:目标行不在任何符号内，未追踪调用方'
        )
        continue
      }
      const head = '调用方:'
      try {
        const chain = await buildCallChain(root, {
          file: rel,
          name: group.node.path,
          start: group.node.start,
          end: group.node.end
        })
        blocks.push(chain.lines.length > 0 ? `${head}\n${chain.lines.join('\n')}` : `${head}未找到调用方`)
      } catch (error) {
        blocks.push(`${head}生成失败（${error instanceof Error ? error.message : String(error)}）`)
      }
    }
    if (truncatedLines > 0) {
      blocks.push(
        `提示：${truncatedLines} 行超长行已截断（仅显示前 ${LONG_LINE_HEAD} / 后 ${LONG_LINE_TAIL} 字符）；完整内容请把前 ${LONG_LINE_HEAD} 字符和后 ${LONG_LINE_TAIL} 字符分别填入 read_long_line --path ${rel} --start <start> --end <end>`
      )
    }
    entry = entry ?? { hash, ranges: [], whole: false, outline: false, skeleton: false }
    entry.hash = hash
    if (!entry.whole) {
      entry.ranges = mergeRanges([...(entry.ranges ?? []), ...usedRanges], { mergeAdjacent: true })
    }
    ledger.files[rel] = entry
    saveLedger(root, ledger)
    debug('read', 'line mode rendered', {
      path: rel,
      lines: lineList,
      expand: expandArg,
      ranges: usedRanges,
      symbols: ordered.filter((group) => group.node).map((group) => group.symbol),
      chain: chainArg
    })
    return blocks.join('\n\n')
  }

  if ((modeOutline || modeSkeleton) && !symbolArg) {
    debug('read', 'outline/skeleton mode', {
      path: rel,
      outline: modeOutline,
      skeleton: modeSkeleton,
      totalLines,
      ledgerHit: Boolean(entry && (modeOutline ? entry.outline : entry.skeleton))
    })
    if (entry && !fresh && (modeOutline ? entry.outline : entry.skeleton)) {
      if (ledgerDirty) {
        saveLedger(root, ledger)
      }
      const label = modeOutline ? '骨架树' : '骨架代码'
      return `该文件的${label}已在上文（文件未改动），不重复上传：${rel}`
    }
    const ctx = await prepareContextFor(rel, root, prepareOpts)
    const tree = buildOutline(rel, content, { treeSitter: ctx.treeSitter })
    const rendered = modeOutline ? renderOutline(tree) : renderSkeleton(tree, content)
    const limited = limitTextLines(
      ctx.notice ? `提示：${ctx.notice}\n${rendered}` : rendered,
      maxLines,
      '（骨架输出已按 --max-lines 截断）'
    )
    entry = entry ?? { hash, ranges: [], whole: false, outline: false, skeleton: false }
    entry.hash = hash
    if (modeOutline) {
      entry.outline = true
    } else {
      entry.skeleton = true
    }
    ledger.files[rel] = entry
    saveLedger(root, ledger)
    debug('read', 'outline/skeleton rendered', {
      path: rel,
      engine: tree.engine,
      symbols: tree.flat.length,
      lines: limited.text.split('\n').length,
      truncated: limited.truncated
    })
    return limited.text
  }

  let symbolBlocks = []
  let symbolContext = null
  let symbolTree = null
  let wholeFileRangeRef = null
  const rangeWarnings = []
  const symbolNodes = []
  if (symbolArg) {
    const refs = parseSymbolList(symbolArg)
    const parsedRefs = refs.map((ref) => ({ ref, ...parseAttachedRange(ref) }))
    const wholeRef = parsedRefs.find((item) => isWholeFileSymbolRef(item.symbol) && !item.slice)
    if (wholeRef) {
      const wholeRange = { start: 1, end: Math.max(1, totalLines) }
      const slice = wholeRef.slice ? clampRange(wholeRef.slice, totalLines, rangeWarnings) : null
      const range = slice ? intersectRanges(wholeRange, slice) : wholeRange
      if (range) {
        symbolBlocks = [{ range, symbolPath: wholeRef.ref, scope: range }]
      }
    } else {
      symbolContext = await prepareContextFor(rel, root, prepareOpts)
      symbolTree = buildOutline(rel, content, { treeSitter: symbolContext.treeSitter })
      const tree = symbolTree
      for (const item of parsedRefs) {
        const resolvedSymbol = resolveSymbolRef(tree, item.symbol)
        if (!resolvedSymbol.ok) {
          throw new Error(resolvedSymbol.error)
        }
        const baseRange = resolvedSymbol.wholeFile
          ? { start: 1, end: Math.max(1, totalLines) }
          : resolvedSymbol.range
        let range = baseRange
        if (item.slice) {
          const slice = clampRange(item.slice, totalLines, rangeWarnings)
          if (!slice) {
            continue
          }
          range = intersectRanges(baseRange, slice)
          if (!range) {
            throw new Error(
              `符号「${item.symbol}」${formatDisplayRange(baseRange.start, baseRange.end)} 与指定范围 ${formatDisplayRange(slice.start, slice.end)} 无交集`
            )
          }
        }
        if (resolvedSymbol.wholeFile) {
          if (item.slice && !wholeFileRangeRef) {
            wholeFileRangeRef = item.ref
          }
          symbolBlocks.push({ range, symbolPath: item.ref, scope: range })
          continue
        }
        symbolBlocks.push({
          range,
          symbolPath: item.slice ? item.ref : resolvedSymbol.node.path,
          scope: range
        })
        symbolNodes.push({
          name: resolvedSymbol.node.path,
          start: resolvedSymbol.node.start,
          end: resolvedSymbol.node.end
        })
      }
    }
  }

  if (focusTreeMode) {
    const focusRanges = mergeRanges(symbolBlocks.map((block) => block.range))
    const ctx = symbolContext ?? (await prepareContextFor(rel, root, prepareOpts))
    const tree = symbolTree ?? buildOutline(rel, content, { treeSitter: ctx.treeSitter })
    const warningText = rangeWarnings.length > 0
      ? `警告：${rangeWarnings.join('；')}`
      : ''
    if (totalLines === 0) {
      entry = entry ?? { hash, ranges: [], whole: false, outline: false, skeleton: false }
      entry.hash = hash
      entry.whole = true
      ledger.files[rel] = entry
      saveLedger(root, ledger)
      return `文件：${rel}（共 0 行；本次 0 行 / 0 字符）`
    }
    if (focusRanges.length === 0) {
      return [warningText, renderOutline(tree)].filter(Boolean).join('\n')
    }
    const focusMask = maskFromRanges(focusRanges, totalLines)
    const coveredMask = entry && !fresh
      ? maskFromRanges(entry.whole ? [{ start: 1, end: totalLines }] : (entry.ranges ?? []), totalLines)
      : new Uint8Array(totalLines + 2)
    const coveredFocusMask = new Uint8Array(totalLines + 2)
    const visibleMask = new Uint8Array(totalLines + 2)
    for (let line = 1; line <= totalLines; line++) {
      if (focusMask[line]) {
        if (coveredMask[line]) {
          coveredFocusMask[line] = 1
        } else {
          visibleMask[line] = 1
        }
      }
    }
    const visibleRanges = maskToRanges(visibleMask, totalLines)
    const visibleLines = visibleRanges.reduce((sum, range) => sum + range.end - range.start + 1, 0)
    const visibleChars = visibleRanges.reduce((sum, range) => sum + rangeDisplayChars(range, lines), 0)
    const skippedFocus = maskToRanges(coveredFocusMask, totalLines)
    debug('read', 'focused tree mode', {
      path: rel,
      totalLines,
      focusRanges,
      visibleRanges,
      skippedRanges: skippedFocus,
      budget: { maxLines, maxChars, maxTokens },
      ledgerHit: Boolean(entry)
    })
    if (visibleLines === 0) {
      if (ledgerDirty) {
        saveLedger(root, ledger)
      }
      return [
        warningText,
        '该内容已在上文（文件未改动），不重复上传：',
        ...focusRanges.map((range) => `- ${rel} ${formatDisplayRange(range.start, range.end)}`)
      ].filter(Boolean).join('\n')
    }
    if (visibleLines > maxLines || visibleChars > maxChars) {
      const notice = [
        ctx.notice,
        `正文未上传：请求 ${visibleLines} 行 / ${visibleChars} 字符，超出预算 ${maxLines} 行 / ${maxChars} 字符。`,
        '请按更小范围或更具体的 --symbol 读取。'
      ].filter(Boolean).join(' ')
      const outlineText = limitTextLines(
        notice ? `${notice}\n${renderOutline(tree)}` : renderOutline(tree),
        maxLines,
        '（骨架输出已按 --max-lines 截断）'
      )
      return [warningText, outlineText.text].filter(Boolean).join('\n')
    }
    const rendered = renderFocusedTree({
      tree,
      contentLines: lines,
      focusMask: visibleMask,
      withSignature: modeOutline
    })
    const leadingNotices = [warningText, ctx.notice ? `提示：${ctx.notice}` : ''].filter(Boolean)
    const blocks = []
    if (leadingNotices.length > 0) {
      blocks.push(leadingNotices.join('\n'))
    }
    if (skippedFocus.length > 0) {
      blocks.push(`已跳过已读范围：${skippedFocus.map((range) => formatDisplayRange(range.start, range.end)).join(', ')}`)
    }
    const focusLabels = focusRanges.slice(0, 8).map((range) => formatRangeMark(range.start, range.end)).join(', ')
    const focusSuffix = focusRanges.length > 8 ? ` 等 ${focusRanges.length} 段` : ''
    blocks.push(`L1 ${rel}（共 ${totalLines} 行；骨架来源：${tree.engine}；焦点：${focusLabels}${focusSuffix}）`)
    blocks.push(rendered.text)
    if (rendered.truncatedLongLines > 0) {
      blocks.push(
        `提示：${rendered.truncatedLongLines} 行超长行已截断（仅显示前 ${LONG_LINE_HEAD} / 后 ${LONG_LINE_TAIL} 字符）；完整内容请把前 ${LONG_LINE_HEAD} 字符和后 ${LONG_LINE_TAIL} 字符分别填入 read_long_line --path ${rel} --start <start> --end <end>`
      )
    }
    const focusHint = wholeFileRangeHint(wholeFileRangeRef, tree)
    if (focusHint) {
      blocks.push(focusHint)
    }
    entry = entry ?? { hash, ranges: [], whole: false, outline: false, skeleton: false }
    entry.hash = hash
    if (modeOutline) {
      entry.outline = true
    } else {
      entry.skeleton = true
    }
    entry.ranges = mergeRanges([...(entry.ranges ?? []), ...rendered.ranges], { mergeAdjacent: true })
    ledger.files[rel] = entry
    saveLedger(root, ledger)
    debug('read', 'focused tree rendered', {
      path: rel,
      outputRanges: rendered.ranges,
      bodyLines: rendered.bodyLines,
      bodyChars: rendered.bodyChars
    })
    return blocks.join('\n\n')
  }

  if (totalLines === 0) {
    entry = entry ?? { hash, ranges: [], whole: false, outline: false, skeleton: false }
    entry.hash = hash
    entry.whole = true
    ledger.files[rel] = entry
    saveLedger(root, ledger)
    return `文件：${rel}（共 0 行；本次 0 行 / 0 字符）`
  }

  let requestedBlocks
  if (symbolBlocks.length > 0) {
    requestedBlocks = symbolBlocks
  } else if (modeWhole) {
    requestedBlocks = [{ range: { start: 1, end: totalLines }, symbolPath: null, scope: null }]
  } else {
    throw new Error('需要指定读取范围')
  }
  const expandTree = buildOutline(rel, content, {})
  const expandInput = {
    flat: expandTree.flat.map((node) => ({
      symbol: { start: node.start, end: node.end },
      depth: node.depth
    }))
  }
  const expandedBlocks = []
  for (const block of requestedBlocks) {
    const expanded = await runCoreRangeExpand({
      tree: expandInput,
      ranges: [[block.range.start, block.range.end]],
      scope: block.scope ?? null,
      maxLines: 100
    })
    if (expanded.ok) {
      for (const [start, end] of expanded.ranges) {
        expandedBlocks.push({ range: { start, end }, symbolPath: block.symbolPath })
      }
    } else {
      expandedBlocks.push(block)
    }
  }
  requestedBlocks = mergeSymbolBlocks(expandedBlocks)
  const warningText = rangeWarnings.length > 0
    ? `警告：${rangeWarnings.join('；')}`
    : ''

  let outputBlocks = requestedBlocks
  const skippedRanges = []
  if (entry && !fresh) {
    if (entry.whole) {
      skippedRanges.push(...outputBlocks.map((block) => block.range))
      outputBlocks = []
    } else {
      const covered = entry.ranges ?? []
      outputBlocks = []
      for (const block of requestedBlocks) {
        if (isRangeCovered(block.range, covered)) {
          skippedRanges.push(block.range)
        } else {
          outputBlocks.push(block)
        }
      }
    }
  }
  if (outputBlocks.length === 0) {
    if (ledgerDirty) {
      saveLedger(root, ledger)
    }
    return [
      warningText,
      `该内容已在上文（文件未改动），不重复上传：`,
      ...skippedRanges.map((range) => `- ${rel} ${formatDisplayRange(range.start, range.end)}`)
    ].filter(Boolean).join('\n')
  }

  const totalRequestedLines = outputBlocks.reduce((sum, block) => sum + block.range.end - block.range.start + 1, 0)
  const displayLine = (lineNo) => truncateLongLine(lines[lineNo - 1] ?? '')
  const totalRequestedChars = outputBlocks.reduce((sum, block) => {
    let chars = 0
    for (let line = block.range.start; line <= block.range.end; line++) {
      chars += displayLine(line).length
    }
    return sum + chars
  }, 0)
  debug('read', 'range read requested', {
    path: rel,
    totalLines,
    requestedRanges: requestedBlocks.map((block) => block.range),
    rangeWarnings,
    outputRanges: outputBlocks.map((block) => block.range),
    totalRequestedLines,
    totalRequestedChars,
    budget: { maxLines, maxChars, maxTokens },
    symbol: symbolBlocks.map((block) => block.symbolPath).join(', '),
    ledgerHit: Boolean(entry)
  })
  // 默认无预算限制；仅显式传入 --max-lines / --max-tokens / --max-chars 时才会触发下方限制。
  if (totalRequestedLines > maxLines || totalRequestedChars > maxChars) {
    const ctx = symbolContext ?? (await prepareContextFor(rel, root, prepareOpts))
    const tree = buildOutline(rel, content, { treeSitter: ctx.treeSitter })
    const outlineText = renderOutline(tree)
    const notice = [
      ctx.notice,
      `正文未上传：请求 ${totalRequestedLines} 行 / ${totalRequestedChars} 字符，超出预算 ${maxLines} 行 / ${maxChars} 字符。`,
      '请按更小范围或更具体的 --symbol 读取。'
    ]
      .filter(Boolean)
      .join(' ')
    return [warningText, notice, outlineText].filter(Boolean).join('\n')
  }

  const ctxNotice = symbolContext?.notice ?? null
  const blocks = []
  const leadingNotices = [warningText, ctxNotice ? `提示：${ctxNotice}` : ''].filter(Boolean)
  if (leadingNotices.length > 0) {
    blocks.push(leadingNotices.join('\n'))
  }
  if (skippedRanges.length > 0) {
    blocks.push(
      `已跳过已读范围：${skippedRanges.map((range) => formatDisplayRange(range.start, range.end)).join(', ')}`
    )
  }
  const chainSymbols = []
  for (const node of symbolNodes) {
    if (!chainSymbols.some((item) => item.start === node.start && item.name === node.name)) {
      chainSymbols.push(node)
    }
  }
  const emittedChains = new Set()
  const appendChain = async (symbol) => {
    const key = `${symbol.start}:${symbol.name}`
    if (emittedChains.has(key)) {
      return
    }
    emittedChains.add(key)
    const head = '调用方:'
    try {
      const chain = await buildCallChain(root, {
        file: rel,
        name: symbol.name,
        start: symbol.start,
        end: symbol.end
      })
      blocks.push(chain.lines.length > 0 ? `${head}\n${chain.lines.join('\n')}` : `${head}未找到调用方`)
    } catch (error) {
      blocks.push(`${head}生成失败（${error instanceof Error ? error.message : String(error)}）`)
    }
  }
  for (const block of outputBlocks) {
    blocks.push(outputRangeBlock(rel, block.range, lines, totalLines, block.symbolPath, null, false))
    if (chainArg) {
      for (const symbol of chainSymbols) {
        if (symbol.start <= block.range.end && symbol.end >= block.range.start) {
          await appendChain(symbol)
        }
      }
    }
  }
  const rangeHint = wholeFileRangeHint(wholeFileRangeRef, symbolTree)
  if (rangeHint) {
    blocks.push(rangeHint)
  }

  entry = entry ?? { hash, ranges: [], whole: false, outline: false, skeleton: false }
  entry.hash = hash
  if (modeWhole && !symbolArg) {
    entry.whole = true
    entry.ranges = [{ start: 1, end: totalLines }]
  } else {
    entry.ranges = mergeRanges(
      [...(entry.ranges ?? []), ...outputBlocks.map((block) => block.range)],
      { mergeAdjacent: true }
    )
  }
  ledger.files[rel] = entry
  saveLedger(root, ledger)
  debug('read', 'range read rendered', {
    path: rel,
    outputRanges: outputBlocks.map((block) => block.range),
    skippedRanges,
    blocks: blocks.length
  })
  return blocks.join('\n\n')
}

function parseReadPlanItems(root, raw) {
  const text = String(raw ?? '').trim()
  if (!text) {
    throw new Error('--plan 不能为空：请传入 JSON 数组或 plan 文件路径')
  }
  let jsonText = text
  if (!text.startsWith('[') && !text.startsWith('{')) {
    let planFile = null
    try {
      planFile = resolveInsideRoot(root, text, { mustExist: true })
    } catch (error) {
      throw new Error(`--plan 文件不存在或不在工作区内：${text}（${error.message}）`)
    }
    jsonText = readFileSync(planFile.abs, 'utf8')
  }
  let parsed
  try {
    parsed = JSON.parse(jsonText)
  } catch (error) {
    throw new Error(`--plan 不是合法 JSON：${error.message}`)
  }
  const items = Array.isArray(parsed) ? parsed : parsed?.items
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('--plan 必须是非空数组，或包含非空 items 数组的对象')
  }
  return items
}

function normalizePlanItem(item, index) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new Error(`--plan 第 ${index + 1} 项必须是对象`)
  }
  const normalized = {}
  for (const [key, value] of Object.entries(item)) {
    if (key === 'symbols') {
      normalized.symbol = Array.isArray(value) ? value.join(',') : String(value ?? '')
    } else if (key === 'symbol' && Array.isArray(value)) {
      normalized.symbol = value.join(',')
    } else if (key === 'paths' && normalized.path === undefined) {
      normalized.path = Array.isArray(value) ? value[0] : value
    } else {
      normalized[key] = value
    }
  }
  if (normalized.path === undefined || normalized.path === null || normalized.path === '') {
    throw new Error(`--plan 第 ${index + 1} 项缺少 path`)
  }
  normalized.path = String(normalized.path)
  return normalized
}

function parseReadPathList(options) {
  const raw = [options.path, options.paths].flat().filter((value) => value !== undefined && value !== true)
  const paths = []
  for (const item of raw) {
    const text = String(item).trim()
    if (!text) {
      continue
    }
    let parts
    if (text.startsWith('[')) {
      try {
        const parsed = JSON.parse(text)
        if (!Array.isArray(parsed)) {
          throw new Error('路径数组格式不正确')
        }
        parts = parsed
      } catch (error) {
        throw new Error(`路径 JSON 解析失败：${error.message}`)
      }
    } else {
      parts = text.split(/[,，\n]/)
    }
    for (const part of parts) {
      if (typeof part !== 'string') {
        throw new Error('路径必须是字符串')
      }
      const value = part.trim()
      if (value && !paths.includes(value)) {
        paths.push(value)
      }
    }
  }
  return paths
}

/** --outline / --skeleton 一次查多个文件；其他批量读取请使用 --plan。 */
export async function runReadMulti(root, options) {
  const paths = parseReadPathList(options)
  if (paths.length === 0) {
    throw new Error('需要指定 --path / --paths')
  }
  if (paths.length === 1) {
    const itemOptions = { ...options, path: paths[0] }
    delete itemOptions.paths
    return { output: await runRead(root, itemOptions), exitCode: 0 }
  }
  if (paths.length > 1) {
    const hasMode = optBool(options, 'outline', false) || optBool(options, 'skeleton', false)
    if (!hasMode || options.symbol !== undefined || optBool(options, 'whole', false)) {
      throw new Error('多文件仅支持 --outline / --skeleton（不带 --symbol）；其他批量读取请用 --plan')
    }
  }
  const outputs = []
  let failed = 0
  for (const path of paths) {
    const itemOptions = { ...options, path }
    delete itemOptions.paths
    try {
      outputs.push(await runRead(root, itemOptions))
    } catch (error) {
      failed++
      outputs.push(`错误（${path}）：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { output: outputs.join('\n\n'), exitCode: failed > 0 ? 1 : 0 }
}

export async function runReadPlan(root, options) {
  const items = parseReadPlanItems(root, options.plan)
  const outputs = []
  let failed = 0
  for (let index = 0; index < items.length; index++) {
    const item = normalizePlanItem(items[index], index)
    const itemOptions = { ...options, ...item }
    delete itemOptions.plan
    try {
      outputs.push(await runRead(root, itemOptions))
    } catch (error) {
      failed++
      outputs.push(`错误（#${index + 1} ${item.path}）：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { output: outputs.join('\n\n'), exitCode: failed > 0 ? 1 : 0 }
}

export async function runReadLongLine(root, options) {
  const inputPath = optString(options, 'path')
  if (options.start === undefined || options.end === undefined) {
    throw new Error('read_long_line 需要指定 --start 和 --end')
  }
  const start = optString(options, 'start')
  const end = optString(options, 'end')
  if (!start || !end) {
    throw new Error('read_long_line 的 --start 和 --end 不能为空')
  }
  const resolved = resolveInsideRoot(root, inputPath, { mustExist: true })
  const rel = resolved.rel
  const stat = statSync(resolved.abs)
  if (!stat.isFile()) {
    throw new Error(`--path 必须指向文件：${inputPath}`)
  }
  const raw = readFileSync(resolved.abs, 'utf8')
  const content = raw.startsWith('\uFEFF') ? raw.slice(1) : raw
  const lines = splitLines(content)
  const totalLines = lines.length
  if (totalLines === 0) {
    return `文件：${rel}（共 0 行；本次 0 行 / 0 字符）`
  }
  const matchedLines = []
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (line.length > start.length + end.length && line.startsWith(start) && line.endsWith(end)) {
      matchedLines.push(index + 1)
    }
  }
  if (matchedLines.length === 0) {
    throw new Error('未找到匹配 start + 省略内容 + end 的超长行')
  }
  const ranges = []
  for (const lineNo of matchedLines) {
    const last = ranges[ranges.length - 1]
    if (last && lineNo === last.end + 1) {
      last.end = lineNo
    } else {
      ranges.push({ start: lineNo, end: lineNo })
    }
  }
  const blocks = []
  for (const range of ranges) {
    blocks.push(outputRangeBlock(rel, range, lines, totalLines, null, null, true))
  }
  return blocks.join('\n\n')
}
