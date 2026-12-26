import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { optBool, optString } from './args.mjs'
import { prepareOutlineContext } from './parser.mjs'
import { debug } from './debug.mjs'
import {
  atomicWriteFile,
  countLines,
  detectEol,
  fileHash,
  normalizeNewlines,
  resolveInsideRoot
} from './fs-utils.mjs'
import { invalidateLedgerEntry, loadLedger } from './ledger.mjs'
import {
  buildOutline,
  isWholeFileSymbolRef,
  resolveSymbolRef
} from './outline.mjs'
import { formatRangeMark, parseRangeMark } from './range.mjs'

const MAX_PATCH_EDITS = 32
const MAX_PATCH_TEXT_CHARS = 200000
const REGEX_SUMMARY_HEAD_CHARS = 15
const REGEX_SUMMARY_TAIL_CHARS = 15
const DELETE_SYMBOL_MARKER = '$delete symbol$'

export function normalizePatchEdits(value, options = {}) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('edits 必须是非空数组')
  }
  if (value.length > MAX_PATCH_EDITS) {
    throw new Error(`一次最多修改 ${MAX_PATCH_EDITS} 处`)
  }
  const symbol = typeof options.symbol === 'string' ? options.symbol.trim() : ''
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`第 ${index + 1} 处修改格式不正确`)
    }
    if (item.start_line != null || item.end_line != null) {
      throw new Error(
        `第 ${index + 1} 处修改不再使用 start_line / end_line：行范围已删除。`
      )
    }
    if (
      item.old_text != null ||
      item.regex != null ||
      item.old_text_start != null ||
      item.old_text_end != null
    ) {
      throw new Error(
        `第 ${index + 1} 处修改不再使用 old_text / regex / old_text_start / old_text_end。`
      )
    }
    if (item.old_start == null) {
      throw new Error(
        `第 ${index + 1} 处修改需要 old_start（旧文本起点锚点，纯文字匹配）。`
      )
    }
    if (typeof item.old_start !== 'string') {
      throw new Error(`第 ${index + 1} 处修改的 old_start 必须是字符串`)
    }
    if (item.expect_first_line != null || item.expect_last_line != null) {
      throw new Error(
        `第 ${index + 1} 处修改不支持 expect_first_line / expect_last_line：已取消按行删除。`
      )
    }
    const oldStart = item.old_start

    if (oldStart === DELETE_SYMBOL_MARKER) {
      if (!symbol) {
        throw new Error(
          `第 ${index + 1} 处修改的 old_start="${DELETE_SYMBOL_MARKER}" 表示按符号删除，必须给顶层 --symbol；不支持按行号删除`
        )
      }
      if (isWholeFileSymbolRef(symbol)) {
        throw new Error(
          `第 ${index + 1} 处修改不能用 "$file$" 删除整份文件。`
        )
      }
      if (item.new_text != null && item.new_text !== '') {
        throw new Error(
          `第 ${index + 1} 处修改按符号删除时不用给 new_text（新内容必须为空）`
        )
      }
      return { oldStart: DELETE_SYMBOL_MARKER, newText: '', symbol, deleteSymbol: symbol }
    }
    if (oldStart === '$delete lines$') {
      throw new Error(
        `第 ${index + 1} 处修改的 old_start="$delete lines$" 已停用：不支持按行号删除。`
      )
    }
    if (item.old_end != null && typeof item.old_end !== 'string') {
      throw new Error(`第 ${index + 1} 处修改的 old_end 必须是字符串`)
    }
    const oldEnd = item.old_end ?? ''
    if (!oldStart) {
      throw new Error(`第 ${index + 1} 处修改的 old_start 不能为空`)
    }
    // old_end 缺省或传空字符串：表示只替换 old_start 本身，不再写结尾锚点。
    if (oldStart === oldEnd) {
      throw new Error(
        `第 ${index + 1} 处修改的 old_start 与 old_end 不能相同。`
      )
    }
    if (item.middle_regex != null && typeof item.middle_regex !== 'string') {
      throw new Error(`第 ${index + 1} 处修改的 middle_regex 必须是字符串（可选正则表达式）`)
    }
    const middleRegex = typeof item.middle_regex === 'string' ? item.middle_regex : undefined
    if (middleRegex !== undefined) {
      if (!middleRegex) {
        throw new Error(
          `第 ${index + 1} 处修改的 middle_regex 不能为空。`
        )
      }
      try {
        new RegExp(middleRegex, 's')
      } catch (error) {
        throw new Error(
          `第 ${index + 1} 处修改的 middle_regex 不是合法的正则表达式「${middleRegex}」：${error.message}`
        )
      }
    }
    if (typeof item.new_text !== 'string') {
      throw new Error(
        `第 ${index + 1} 处修改需要 new_text（替换 old_start 到 old_end 整段的新内容，字面量）。`
      )
    }
    if (
      oldStart.length > MAX_PATCH_TEXT_CHARS ||
      oldEnd.length > MAX_PATCH_TEXT_CHARS ||
      item.new_text.length > MAX_PATCH_TEXT_CHARS ||
      (middleRegex?.length ?? 0) > MAX_PATCH_TEXT_CHARS
    ) {
      throw new Error(`第 ${index + 1} 处修改的单段内容不能超过 ${MAX_PATCH_TEXT_CHARS} 字符`)
    }
    return {
      oldStart,
      oldEnd,
      ...(middleRegex !== undefined ? { middleRegex } : {}),
      newText: item.new_text
    }
  })
}

/** 按 old_start / old_end 锚点定位：从 old_start 起点到最近的满足 middle_regex 的 old_end 终点（含两端）。 */
function lookupOldText(text, edit, normalize) {
  const anchor = normalize(edit.oldStart)
  if (!anchor) {
    return { anchor, matches: [], miss: 'no-start' }
  }
  if (edit.oldEnd === undefined) {
    return { anchor, matches: [], miss: 'no-end' }
  }
  if (edit.oldEnd === '') {
    const matches = []
    let from = 0
    while (from <= text.length) {
      const startAt = text.indexOf(anchor, from)
      if (startAt < 0) {
        break
      }
      matches.push({ index: startAt, text: text.slice(startAt, startAt + anchor.length) })
      from = startAt + anchor.length
    }
    return { anchor, matches, ...(matches.length === 0 ? { miss: 'no-start' } : {}) }
  }
  const endAnchor = normalize(edit.oldEnd)
  if (!endAnchor) {
    return { anchor, matches: [], miss: 'no-end' }
  }
  let middlePattern = null
  if (edit.middleRegex !== undefined) {
    try {
      middlePattern = new RegExp(normalize(edit.middleRegex), 's')
    } catch (error) {
      throw new Error(
        `middle_regex 不是合法的正则表达式「${edit.middleRegex}」：${error.message}`
      )
    }
  }
  const matches = []
  let foundStart = false
  let foundEnd = false
  let middleOk = false
  let from = 0
  while (from <= text.length) {
    const startAt = text.indexOf(anchor, from)
    if (startAt < 0) {
      break
    }
    foundStart = true
    const middleStart = startAt + anchor.length
    // 兼容 AI 把 old_end 写成 old_start 的子串/后缀：按替换 old_start 本身处理。
    if (anchor.includes(endAnchor) && (!middlePattern || middlePattern.test(''))) {
      foundEnd = true
      matches.push({ index: startAt, text: anchor })
      from = middleStart
      continue
    }
    let searchFrom = startAt
    while (searchFrom <= text.length) {
      const endAt = text.indexOf(endAnchor, searchFrom)
      if (endAt < 0) {
        break
      }
      const endStop = endAt + endAnchor.length
      if (endStop <= middleStart) {
        // old_end 完全落在 old_start 内（终点不晚于 old_start 终点）：跳过，继续向后找。
        searchFrom = endAt + 1
        continue
      }
      foundEnd = true
      const middle = endAt < middleStart ? '' : text.slice(middleStart, endAt)
      if (middlePattern && !middlePattern.test(middle)) {
        searchFrom = endAt + 1
        continue
      }
      if (middlePattern) {
        middleOk = true
      }
      matches.push({ index: startAt, text: text.slice(startAt, endStop) })
      break
    }
    from = startAt + anchor.length
  }
  let miss
  if (matches.length === 0) {
    if (!foundStart) {
      miss = 'no-start'
    } else if (!foundEnd) {
      miss = 'no-end'
    } else if (middlePattern && !middleOk) {
      miss = 'middle-regex'
    }
  }
  return { anchor, matches, ...(miss ? { miss } : {}) }
}

function lineStartsOf(content, eol) {
  if (!content) {
    return []
  }
  const starts = [0]
  for (let at = content.indexOf(eol); at >= 0; at = content.indexOf(eol, at + eol.length)) {
    starts.push(at + eol.length)
  }
  if (starts.length > 1 && starts[starts.length - 1] === content.length) {
    starts.pop()
  }
  return starts
}

function truncatedAnchor(text) {
  const flat = text.replace(/\r\n|\r|\n/g, '\\n')
  return flat.length > 120 ? `${flat.slice(0, 60)}…${flat.slice(-50)}` : flat
}

const MAX_HINT_LINES = 60
const SNIPPET_CHARS = 120
const trimEnd = (text) => text.replace(/[ \t]+$/, '')
const trimBoth = (text) => text.replace(/^[ \t]+|[ \t]+$/g, '')
const squeeze = (text) => text.replace(/[ \t]+/g, '')

function markTrailing(text) {
  return text.replace(/[ \t]+$/, (blank) => blank.replace(/ /g, '␠').replace(/\t/g, '⇥'))
}

function snippet(text) {
  const shown = markTrailing(text)
  return shown.length > SNIPPET_CHARS ? `…${shown.slice(-SNIPPET_CHARS)}` : shown
}

function describeIndent(text) {
  const indent = /^[ \t]*/.exec(text)?.[0] ?? ''
  if (!indent) {
    return '无缩进'
  }
  const tabs = (indent.match(/\t/g) ?? []).length
  const spaces = indent.length - tabs
  return [tabs ? `${tabs} 个制表符` : '', spaces ? `${spaces} 个空格` : '']
    .filter(Boolean)
    .join(' + ')
}

function trailingBlank(text) {
  return /[ \t]+$/.exec(text)?.[0] ?? ''
}

function describeDifference(kind, fileLine, givenLine, label = 'old_start') {
  if (kind === 'trailing-space') {
    const actual = trailingBlank(fileLine)
    const given = trailingBlank(givenLine)
    if (actual === given) return ''
    if (actual && !given) {
      return `文件这一行行尾有 ${actual.length} 个空白（${markTrailing(actual)}），你的 ${label} 没有`
    }
    if (given && !actual) {
      return `你的 ${label} 行尾多了 ${given.length} 个空白（${markTrailing(given)}），文件里没有`
    }
    return '行尾空白写法不同（空格 / 制表符不一致）'
  }
  if (kind === 'indent') {
    const fileIndent = describeIndent(fileLine)
    const givenIndent = describeIndent(givenLine)
    if (fileIndent === givenIndent) return ''
    return `缩进不同：文件是 ${fileIndent}，你的 ${label} 是 ${givenIndent}`
  }
  if (kind === 'whitespace') {
    return '正文相同但空白写法不同（空格 / 制表符不一致）'
  }
  return ''
}

function diagnosePatchMiss(content, oldText, eol, label = 'old_start') {
  const fileLines = content.split(eol)
  const givenLines = oldText.split(eol)
  const limit = Math.min(givenLines.length, MAX_HINT_LINES)
  const forms = [
    { kind: 'trailing-space', norm: trimEnd },
    { kind: 'indent', norm: trimBoth },
    { kind: 'whitespace', norm: squeeze }
  ]
  let best = { score: 0, start: 0, kind: 'content' }
  for (const form of forms) {
    const file = fileLines.map(form.norm)
    const given = givenLines.slice(0, limit).map(form.norm)
    for (let start = 0; start + limit <= file.length; start++) {
      let matched = 0
      while (matched < limit && file[start + matched] === given[matched]) {
        matched++
      }
      if (matched > best.score) {
        best = { score: matched, start, kind: form.kind }
      }
    }
    if (best.score >= limit) {
      break
    }
  }
  if (best.score === 0) {
    const target = squeeze(givenLines[0] ?? '')
    let near = 0
    let nearScore = -1
    for (let index = 0; index < fileLines.length; index++) {
      const probe = squeeze(fileLines[index])
      let same = 0
      while (same < probe.length && same < target.length && probe[same] === target[same]) {
        same++
      }
      if (same > nearScore) {
        nearScore = same
        near = index
      }
    }
    return {
      line: near + 1,
      kind: 'content',
      fileLine: snippet(fileLines[near] ?? ''),
      givenLine: snippet(givenLines[0] ?? ''),
      detail: '',
      noMatch: nearScore < 8
    }
  }
  let offset = 0
  while (offset < limit && fileLines[best.start + offset] === givenLines[offset]) {
    offset++
  }
  if (offset >= limit) {
    offset = 0
  }
  const fileLine = fileLines[best.start + offset] ?? ''
  const givenLine = givenLines[offset] ?? ''
  return {
    line: best.start + offset + 1,
    kind: best.kind,
    fileLine: snippet(fileLine),
    givenLine: snippet(givenLine),
    detail: describeDifference(best.kind, fileLine, givenLine, label)
  }
}

function formatDiagnosisMiss(displayIndex, where, hint) {
  const label = hint.anchor ?? 'old_start'
  const lines = [
    `第 ${displayIndex} 处修改的${where}找不到 ${label}。`
  ]
  if (hint.detail) {
    lines.push(`  差异：${hint.detail}`)
  }
  lines.push(
    `  文件行：${hint.fileLine}`,
    `  你的 ${label}：${hint.givenLine}`
  )
  return lines.join('\n')
}

function missMessage(index, lookup, label, content, eol, lineOffset = 0) {
  const where = label ? `${label}内` : '文件内'
  const displayIndex = index + 1
  if (lookup.miss === 'no-end') {
    return `第 ${displayIndex} 处修改的${where}找到 old_start「${truncatedAnchor(lookup.anchor)}」，但找不到 old_end，该处未写入。`
  }
  if (lookup.miss === 'middle-regex') {
    return `第 ${displayIndex} 处修改的${where} old_start 结束到 old_end 起点之间内容不匹配 middle_regex，该处未写入。`
  }
  const hint = diagnosePatchMiss(content, lookup.anchor, eol, 'old_start')
  const adjusted = lineOffset ? { ...hint, line: hint.line + lineOffset } : hint
  return formatDiagnosisMiss(displayIndex, where, adjusted)
}

function lineTextAt(content, starts, lineIndex, eol) {
  const from = starts[lineIndex]
  const next = starts[lineIndex + 1]
  const to = next == null ? content.length : next - eol.length
  const text = content.slice(from, to)
  return text.endsWith(eol) ? text.slice(0, -eol.length) : text
}

/** 锚点不在符号范围内时给一小段真实内容，既方便模型改，也不把整段正文塞回上下文。 */
function rangePreview(content, starts, fromLine, toLine, eol) {
  const lines = []
  let chars = 0
  for (let line = fromLine; line <= toLine && lines.length < 12; line++) {
    const shown = snippet(lineTextAt(content, starts, line - 1, eol))
    lines.push(`  ${line} | ${shown}`)
    chars += shown.length
    if (chars > 1200) {
      lines.push('  …（已截断）')
      break
    }
  }
  return lines.join('\n')
}

function multipleMessage(index, lookup, label) {
  const where = label ? `${label}内` : '文件内'
  return `第 ${index + 1} 处修改的 old_start→old_end 在${where}匹配到 ${lookup.matches.length} 段数据，该处未写入。`
}

/** 命中片段摘要：短片段全显；长片段只留头尾各 15 字符，单行输出。 */
function middleRegexMatchSummary(matched) {
  const flat = matched.replace(/\r\n|\r|\n/g, '\\n')
  if (flat.length <= REGEX_SUMMARY_HEAD_CHARS + REGEX_SUMMARY_TAIL_CHARS) {
    return flat
  }
  return `${flat.slice(0, REGEX_SUMMARY_HEAD_CHARS)}...${flat.slice(-REGEX_SUMMARY_TAIL_CHARS)}`
}

/** 同一段文本在文件里出现多次时，取离「原行号位置」最近的那一处。 */
function nearestOccurrence(text, target, hint) {
  let best = -1
  let bestDistance = Number.POSITIVE_INFINITY
  for (let at = text.indexOf(target); at >= 0; at = text.indexOf(target, at + 1)) {
    const distance = Math.abs(at - hint)
    if (distance < bestDistance) {
      best = at
      bestDistance = distance
    }
    if (at >= hint) {
      break
    }
  }
  return best
}

/** 按符号删除：解析符号范围，取出整段原文（含行尾换行）作为待删内容。 */
function planDeleteSymbol(content, starts, tree, edit, index) {
  const symbol = (edit.deleteSymbol ?? edit.symbol ?? '').trim()
  if (!symbol) {
    throw new Error(
      `第 ${index + 1} 处修改的 old_start="${DELETE_SYMBOL_MARKER}" 表示按符号删除，必须给顶层 --symbol（如 "Class › method"）。`
    )
  }
  if (isWholeFileSymbolRef(symbol)) {
    throw new Error(`第 ${index + 1} 处修改不能用 "$file$" 删除整份文件；请指定具体符号。`)
  }
  const resolved = resolveSymbolRef(tree, symbol)
  if (!resolved.ok) {
    throw new Error(
      `第 ${index + 1} 处按符号删除定位失败：${resolved.error}\n提示：删除请指定具体符号，例如 "Class › method"。`
    )
  }
  if (resolved.wholeFile) {
    throw new Error(`第 ${index + 1} 处修改不能用 "$file$" 删除整份文件；请指定具体符号。`)
  }
  const { start, end } = resolved.range
  const lineCount = starts.length
  if (start < 1 || end > lineCount) {
    throw new Error(
      `第 ${index + 1} 处要删除的符号「${resolved.node.path}」超出文件（共 ${lineCount} 行）。`
    )
  }
  const offset = starts[start - 1]
  // 整行删除连同行尾换行一起删掉，不留空行；删到文件末尾时取到 EOF。
  const to = starts[end] ?? content.length
  return {
    start,
    end,
    offset,
    oldText: content.slice(offset, to),
    label: resolved.node.path
  }
}

function resolveScopeRange(scope, updated, lineDelta, options, index) {
  if (scope.type === 'range') {
    const range = {
      start: scope.base.start + lineDelta,
      end: scope.base.end + lineDelta
    }
    return { ok: true, range, label: `${options.path} ${scope.labelText ?? formatRangeMark(range.start, range.end)}` }
  }
  if (scope.type === 'symbol') {
    if (isWholeFileSymbolRef(scope.symbol)) {
      return { ok: true, range: null, label: '文件' }
    }
    const tree = buildOutline(options.path, updated, { treeSitter: options.treeSitter })
    const resolved = resolveSymbolRef(tree, scope.symbol)
    if (!resolved.ok) {
      const firstLine = resolved.error.split('\n')[0]
      return {
        ok: false,
        reason: `symbol「${scope.symbol}」无法定位（${firstLine}）`
      }
    }
    if (resolved.wholeFile) {
      return { ok: true, range: null, label: '文件' }
    }
    return {
      ok: true,
      range: resolved.range,
      label: `symbol「${resolved.node.path}」`
    }
  }
  return { ok: true, range: null, label: '文件' }
}

export function applyFilePatchDetailed(content, edits, options = {}) {
  const eol = detectEol(content)
  const normalize = (text) => normalizeNewlines(text, eol)
  const path = options.path ?? ''
  const rangeSpec = options.parsedRange ?? null
  const rangeText = options.rangeText ?? (rangeSpec ? formatRangeMark(rangeSpec.start, rangeSpec.end) : '')
  const symbol = options.symbol ?? null
  const span = rangeSpec
    ? { type: 'range', base: rangeSpec, labelText: rangeText }
    : symbol && !isWholeFileSymbolRef(symbol)
      ? { type: 'symbol', symbol }
      : { type: 'file' }

  const initialStarts = lineStartsOf(content, eol)
  const plans = new Map()
  const taken = []
  const failures = []
  const failedIndices = new Set()
  const recordFailure = (index, error) => {
    failedIndices.add(index)
    failures.push({
      index,
      message: error instanceof Error ? error.message : String(error)
    })
  }
  const hasDelete = edits.some(
    (edit) => edit.deleteSymbol !== undefined || edit.oldStart === DELETE_SYMBOL_MARKER
  )
  if (hasDelete) {
    const tree = buildOutline(path, content, { treeSitter: options.treeSitter })
    edits.forEach((edit, index) => {
      if (edit.deleteSymbol === undefined && edit.oldStart !== DELETE_SYMBOL_MARKER) {
        return
      }
      try {
        const plan = planDeleteSymbol(content, initialStarts, tree, edit, index)
        for (const other of taken) {
          if (plan.start <= other.end && other.start <= plan.end) {
            throw new Error(
              `第 ${index + 1} 处要删除的符号「${plan.label}」与另一处删除范围重叠；同一轮的删除范围不能交叉。`
            )
          }
        }
        taken.push(plan)
        plans.set(index, plan)
      } catch (error) {
        recordFailure(index, error)
      }
    })
  }

  let updated = content
  let delta = 0
  let lineDelta = 0
  const spots = []

  for (let index = 0; index < edits.length; index++) {
    if (failedIndices.has(index)) {
      continue
    }
    const edit = edits[index]
    const plan = plans.get(index)
    try {
      if (plan) {
        const oldText = plan.oldText
        const first = nearestOccurrence(updated, oldText, Math.max(0, plan.offset + delta))
        if (first < 0) {
          throw new Error(
            `第 ${index + 1} 处要删除的符号「${plan.label}」内容已经不在了。`
          )
        }
        const oldLines = plan.end - plan.start + 1
        spots.push({
          index,
          line: updated.slice(0, first).split(eol).length,
          oldLines,
          newLines: 0,
          oldText,
          newText: ''
        })
        updated = updated.slice(0, first) + updated.slice(first + oldText.length)
        delta -= oldText.length
        lineDelta -= oldLines
        continue
      }

      const newText = normalize(edit.newText)
      const starts = lineStartsOf(updated, eol)
      const lineCount = starts.length
      let located = null
      let fallbackReason = ''
      let fallbackDetail = ''

      if (span.type === 'file') {
        const lookup = lookupOldText(updated, edit, normalize)
        if (lookup.matches.length === 0) {
          throw new Error(missMessage(index, lookup, '', updated, eol))
        }
        if (lookup.matches.length > 1) {
          throw new Error(multipleMessage(index, lookup, ''))
        }
        located = { offset: lookup.matches[0].index, matchedText: lookup.matches[0].text }
      } else {
        const scopeResult = resolveScopeRange(span, updated, lineDelta, options, index)
        if (!scopeResult.ok) {
          fallbackReason = scopeResult.reason
        } else if (!scopeResult.range) {
          const lookup = lookupOldText(updated, edit, normalize)
          if (lookup.matches.length === 0) {
            throw new Error(missMessage(index, lookup, '', updated, eol))
          }
          if (lookup.matches.length > 1) {
            throw new Error(multipleMessage(index, lookup, ''))
          }
          located = { offset: lookup.matches[0].index, matchedText: lookup.matches[0].text }
        } else {
          const range = scopeResult.range
          if (range.start < 1 || range.end > lineCount) {
            fallbackReason =
              span.type === 'range'
                ? `range「${rangeText}」超出文件范围`
                : `symbol「${symbol}」超出文件范围`
          } else {
            const from = starts[range.start - 1]
            const to = starts[range.end] ?? updated.length
            const target = updated.slice(from, to)
            const lookup = lookupOldText(target, edit, normalize)
            if (lookup.matches.length > 1) {
              throw new Error(multipleMessage(index, lookup, scopeResult.label))
            }
            if (lookup.matches.length === 0) {
              fallbackReason =
                span.type === 'range'
                  ? `range「${rangeText}」内找不到 old_start→old_end`
                  : `symbol「${symbol}」范围内找不到 old_start→old_end`
              fallbackDetail = [
                missMessage(index, lookup, scopeResult.label, target, eol, range.start - 1),
                '范围内实际内容：',
                rangePreview(updated, starts, range.start, range.end, eol)
              ].join('\n')
            } else {
              located = {
                offset: from + lookup.matches[0].index,
                matchedText: lookup.matches[0].text
              }
            }
          }
        }
      }

      if (!located) {
        const wholeLookup = lookupOldText(updated, edit, normalize)
        if (wholeLookup.matches.length > 1) {
          throw new Error(
            [
              `第 ${index + 1} 处修改的 ${fallbackReason}。`,
              `已改为整文件唯一匹配，但匹配到 ${wholeLookup.matches.length} 处，无法唯一回退：`,
              multipleMessage(index, wholeLookup, '')
            ].join('\n')
          )
        }
        if (wholeLookup.matches.length === 0) {
          throw new Error(
            [
              `第 ${index + 1} 处修改的 ${fallbackReason}。`,
              '已改为整文件检索，仍找不到 old_start→old_end：',
              fallbackDetail || missMessage(index, wholeLookup, '', updated, eol)
            ].join('\n')
          )
        }
        located = {
          offset: wholeLookup.matches[0].index,
          matchedText: wholeLookup.matches[0].text
        }
      }

      const matchedText = located.matchedText
      const offset = located.offset
      const line = updated.slice(0, offset).split(eol).length
      const oldLines = countLines(matchedText, eol)
      const newLines = countLines(newText, eol)
      if (matchedText === newText) {
        continue
      }
      spots.push({
        index,
        line,
        oldLines,
        newLines,
        oldText: matchedText,
        newText,
        ...(fallbackReason ? { fallbackReason } : {}),
        ...(edit.middleRegex
          ? { middleRegexMatch: middleRegexMatchSummary(matchedText) }
          : {})
      })
      updated = updated.slice(0, offset) + newText + updated.slice(offset + matchedText.length)
      delta += newText.length - matchedText.length
      lineDelta += newLines - oldLines
    } catch (error) {
      recordFailure(index, error)
    }
  }
  return { updated, spots, failures, eol }
}

export function formatPatchResult(result, { dryRun = false } = {}) {
  const { spots, failures } = result
  const fallbackSpots = spots.filter((spot) => spot.fallbackReason)
  const middleSpots = spots.filter((spot) => spot.middleRegexMatch)
  const lines = []
  if (spots.length > 0) {
    const notes = []
    if (fallbackSpots.length > 0) {
      notes.push(`其中 ${fallbackSpots.length} 处未在指定范围找到 old_start→old_end，已改为整文件唯一匹配完成`)
    }
    if (middleSpots.length > 0) {
      notes.push(`${middleSpots.length} 处按 middle_regex 匹配`)
    }
    const head = dryRun
      ? '预览（未写入）'
      : failures.length > 0
        ? `已写入 ${spots.length} 处`
        : '已写入'
    if (notes.length > 0) {
      lines.push(
        `${head}（${spots.length} 处修改${dryRun ? '可' : '已'}写入；${notes.join('；')}）：`
      )
    } else if (dryRun) {
      lines.push(`${head}：${spots.length} 处修改可写入`)
    } else {
      lines.push(head)
    }
    for (const spot of fallbackSpots) {
      lines.push(
        `- 第 ${spot.index + 1} 处修改的 ${spot.fallbackReason}，已改为整文件唯一匹配继续执行。`
      )
    }
    for (const spot of middleSpots) {
      lines.push(`- 第 ${spot.index + 1} 处 middle_regex 匹配：${spot.middleRegexMatch}`)
    }
  } else if (failures.length === 0) {
    lines.push(dryRun ? '预览（未写入）：没有可应用的修改' : '没有需要写入的修改')
  }
  if (failures.length > 0) {
    if (lines.length > 0) {
      lines.push('')
    }
    lines.push(`${dryRun ? '预览失败' : '另有'} ${failures.length} 处${dryRun ? '' : '未写入'}：`)
    for (const failure of failures) {
      lines.push(`- 第 ${failure.index + 1} 处：${failure.message}`)
    }
  }
  return lines.join('\n')
}

/**
 * 模型常把单引号写成 JS 的 \x27（或 \'）；JSON 不支持这两种转义。
 * 仅在首次 JSON.parse 失败后修复这些常见写法，并保留合法转义与双反斜杠。
 */
function repairJsonEscapes(text) {
  let out = ''
  for (let index = 0; index < text.length; index++) {
    const ch = text[index]
    if (ch !== '\\') {
      out += ch
      continue
    }
    const next = text[index + 1]
    if (next === '\\') {
      out += '\\\\'
      index++
      continue
    }
    if (next === 'x') {
      const hex = text.slice(index + 2, index + 4)
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        out += `\\u00${hex}`
        index += 3
        continue
      }
    }
    if (next === "'") {
      out += "'"
      index++
      continue
    }
    out += ch
  }
  return out
}

function parseEditsJson(rawInput) {
  try {
    return JSON.parse(rawInput)
  } catch (error) {
    const repaired = repairJsonEscapes(rawInput)
    if (repaired !== rawInput) {
      try {
        const parsed = JSON.parse(repaired)
        debug('patch', 'edits JSON invalid escapes repaired', { originalError: error.message })
        return parsed
      } catch {
        // 修复后仍不合法：按原始错误提示
      }
    }
    throw new Error(`edits JSON 解析失败：${error.message}`)
  }
}

function readRawEdits(options) {
  if (options.editsFile) {
    return readFileSync(optString(options, 'editsFile'), 'utf8')
  }
  if (options.edits) {
    return optString(options, 'edits')
  }
  try {
    const stdin = readFileSync(0, 'utf8')
    if (stdin.trim()) {
      return stdin
    }
  } catch {
    // 忽略无 stdin
  }
  throw new Error('缺少 edits：请通过 stdin 或 --edits-file 传入 JSON，例如 {"edits":[...]}')
}

export async function runPatch(root, options) {
  if (options.symbol !== undefined && options.range !== undefined) {
    throw new Error('顶层 --symbol 与 --range 互斥，只能提供一个')
  }
  if (options.symbol === true) {
    throw new Error('--symbol 需要一个符号字符串')
  }
  if (options.range === true) {
    throw new Error('--range 需要一个从 read 结果复制的 range 字符串')
  }
  const symbol = options.symbol !== undefined ? String(options.symbol).trim() : null
  const rangeText = options.range !== undefined ? String(options.range).trim() : null
  if (symbol === '') {
    throw new Error('--symbol 不能为空')
  }
  let parsedRange = null
  if (rangeText !== null) {
    parsedRange = parseRangeMark(rangeText)
    if (!parsedRange) {
      throw new Error(
        `range「${rangeText}」格式不正确：应为 "range[12,100]"（直接复制 read 首行显示的 range[12,100]；也兼容直接传 [12,100]、空格与大小写）`
      )
    }
  }

  const rawInput = readRawEdits(options)
  const parsed = parseEditsJson(rawInput)
  const edits = normalizePatchEdits(Array.isArray(parsed) ? parsed : parsed?.edits, { symbol })
  if (rangeText !== null && edits.some((edit) => edit.deleteSymbol !== undefined)) {
    throw new Error('按符号删除不能用 --range：请只用顶层 --symbol 指定要删除的符号，并去掉 --range')
  }

  const inputPath = optString(options, 'path')
  const resolved = resolveInsideRoot(root, inputPath, { mustExist: true })
  const rel = resolved.rel
  const raw = readFileSync(resolved.abs, 'utf8')
  const bom = raw.startsWith('\uFEFF')
  const content = bom ? raw.slice(1) : raw
  const hash = fileHash(raw)
  const dryRun = optBool(options, 'dryRun', false)

  // 授权/收费判断已移到 QA 提问阶段（hooks/session-priority.mjs）；patch 只负责写入，不再因未买断阻止本轮写入。
  const ledger = loadLedger(root)
  const ledgerEntry = ledger.files[rel]
  if (ledgerEntry && ledgerEntry.hash !== hash && !optBool(options, 'force', false)) {
    throw new Error(
      `文件在读取后已发生变化：${rel}。`
    )
  }

  let treeSitter = null
  if (symbol && !isWholeFileSymbolRef(symbol)) {
    const ctx = await prepareOutlineContext(root, { extensions: [extname(rel).toLowerCase()] })
    treeSitter = ctx.treeSitter
  }
  debug('patch', 'start patch', {
    path: rel,
    edits: edits.length,
    symbol,
    range: rangeText,
    dryRun,
    treeSitter: Boolean(treeSitter),
    ledgerEntry: Boolean(ledgerEntry)
  })
  const result = applyFilePatchDetailed(content, edits, {
    path: rel,
    rangeText,
    parsedRange,
    symbol,
    treeSitter
  })
  const changed = result.updated !== content
  if (changed && !dryRun) {
    atomicWriteFile(resolved.abs, `${bom ? '\uFEFF' : ''}${result.updated}`)
    invalidateLedgerEntry(root, rel)
    debug('patch', 'file written', {
      path: rel,
      spots: result.spots.length,
      failures: result.failures.length
    })
  }
  const output = formatPatchResult(result, { dryRun })
  debug('patch', 'patch finished', {
    path: rel,
    spots: result.spots.length,
    failures: result.failures.length,
    changed,
    dryRun
  })
  return {
    output,
    exitCode: result.failures.length > 0 ? 1 : 0,
    spots: result.spots.length,
    failures: result.failures.length
  }
}
