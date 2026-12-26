import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { optBool, optNumber, optString, parseKeywordsInput } from './args.mjs'
import { debug } from './debug.mjs'
import { describeFilters, loadOrCreateFilters, makeFilterMatcher } from './filters.mjs'
import { isProbablyBinary, resolveInsideRoot, toPosix } from './fs-utils.mjs'
import { assertValidRegexKeywords, collectCoreIgnorePaths, runCoreTierScan } from './core-tier.mjs'
import { truncateLongLine } from './long-line.mjs'
import {
  clipHitLineCode,
  estimateTokens,
  formatCoreScanContent,
  formatReportMeta
} from './scan-format.mjs'

export function walkProjectFiles(root, matcher, options = {}) {
  const includeIgnored = options.includeIgnored === true
  const maxFiles = options.maxFiles ?? 50000
  const startAbs = options.startAbs ?? root
  const startRel = options.startRel ?? ''
  const files = []
  let truncated = false
  const visit = (abs, rel) => {
    if (files.length >= maxFiles) {
      truncated = true
      return
    }
    let entries
    try {
      entries = readdirSync(abs, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (files.length >= maxFiles) {
        truncated = true
        return
      }
      if (entry.isSymbolicLink()) {
        continue
      }
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (childRel === '.deep9999-skill') {
          continue
        }
        if (!includeIgnored && matcher.isExcluded(childRel, true)) {
          debug('search', 'skip filtered dir', { path: childRel })
          continue
        }
        visit(join(abs, entry.name), childRel)
        continue
      }
      if (!entry.isFile()) {
        continue
      }
      if (!includeIgnored && matcher.isExcluded(childRel, false)) {
        continue
      }
      let size = 0
      try {
        size = statSync(join(abs, entry.name)).size
      } catch {
        continue
      }
      files.push({ rel: childRel, abs: join(abs, entry.name), size })
    }
  }
  visit(startAbs, startRel)
  return { files, truncated }
}

export function walkForPathFilter(root, matcher, pathFilter, options = {}) {
  const resolved = resolveInsideRoot(root, pathFilter, { mustExist: true })
  const info = statSync(resolved.abs)
  if (info.isDirectory()) {
    return walkProjectFiles(root, matcher, {
      ...options,
      startAbs: resolved.abs,
      startRel: resolved.rel
    })
  }
  if (!options.includeIgnored && matcher.isExcluded(resolved.rel, false)) {
    return { files: [], truncated: false }
  }
  return {
    files: [{ rel: resolved.rel, abs: resolved.abs, size: info.size }],
    truncated: false
  }
}

function compileKeyword(keyword, { regex, caseSensitive }) {
  if (!regex) {
    const needle = caseSensitive ? keyword : keyword.toLowerCase()
    return {
      keyword,
      find(line) {
        const haystack = caseSensitive ? line : line.toLowerCase()
        const out = []
        let from = 0
        while (from <= haystack.length) {
          const at = haystack.indexOf(needle, from)
          if (at < 0) {
            break
          }
          out.push(at)
          from = at + Math.max(1, needle.length)
        }
        return out
      }
    }
  }
  let pattern
  try {
    pattern = new RegExp(keyword, caseSensitive ? 'g' : 'gi')
  } catch (error) {
    throw new Error(`关键词正则不合法「${keyword}」：${error.message}`)
  }
  return {
    keyword,
    find(line) {
      const out = []
      pattern.lastIndex = 0
      for (let match = pattern.exec(line); match; match = pattern.exec(line)) {
        if (match[0].length === 0) {
          pattern.lastIndex++
          if (pattern.lastIndex > line.length) {
            break
          }
          continue
        }
        out.push(match.index)
      }
      return out
    }
  }
}

export function searchInFiles(root, files, keywords, options = {}) {
  const maxHits = options.maxHits ?? 30
  const regex = options.regex === true
  const caseSensitive = options.caseSensitive === true
  const compiled = keywords.map((keyword) => compileKeyword(keyword, { regex, caseSensitive }))
  const resultFiles = []
  let totalHits = 0
  let truncated = false
  let scannedFiles = 0
  let skippedBinary = 0
  let skippedLarge = 0

  for (const file of files) {
    if (truncated) {
      break
    }
    if (file.size > (options.maxFileBytes ?? 2 * 1024 * 1024)) {
      skippedLarge++
      continue
    }
    let buffer
    try {
      buffer = readFileSync(file.abs)
    } catch {
      continue
    }
    if (isProbablyBinary(buffer)) {
      skippedBinary++
      continue
    }
    scannedFiles++
    const rawText = buffer.toString('utf8')
    const text = rawText.startsWith('\uFEFF') ? rawText.slice(1) : rawText
    const lines = text.split(/\r?\n/)
    const hits = []
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
      const line = lines[lineIndex]
      if (!line) {
        continue
      }
      const occurrences = []
      for (const matcher of compiled) {
        for (const col of matcher.find(line)) {
          occurrences.push({ col, keyword: matcher.keyword })
        }
      }
      if (occurrences.length === 0) {
        continue
      }
      occurrences.sort((a, b) => a.col - b.col)
      const seen = new Set()
      for (const occurrence of occurrences) {
        const key = `${occurrence.col}:${occurrence.keyword}`
        if (seen.has(key)) {
          continue
        }
        seen.add(key)
        if (totalHits >= maxHits) {
          truncated = true
          break
        }
        totalHits++
        hits.push({
          line: lineIndex + 1,
          col: occurrence.col + 1,
          keyword: occurrence.keyword,
          lineText: line
        })
      }
      if (truncated) {
        break
      }
    }
    if (hits.length > 0) {
      resultFiles.push({
        path: toPosix(file.rel),
        abs: file.abs,
        hits,
        lines
      })
      debug('search', 'file hit', {
        path: file.rel,
        hits: hits.length,
        totalHits
      })
    }
  }
  return {
    root,
    files: resultFiles,
    totalHits,
    truncated,
    scannedFiles,
    skippedBinary,
    skippedLarge
  }
}

export function cropLine(text, col = 1, max = 200, keywords = '') {
  const words = Array.isArray(keywords) ? keywords : keywords ? [keywords] : []
  return clipHitLineCode(truncateLongLine(String(text ?? ''), keywords), words)
}

function renderFileLines(file, hits, { expand, contextLines, maxChars, currentSize }) {
  const showText = expand === 'hit' || expand === 'context' || (expand === 'auto' && hits.length <= 10)
  const context = expand === 'context' ? contextLines : 0
  const lines = []
  if (!showText) {
    for (const hit of hits) {
      lines.push(`${file.path}:r${hit.line}:${hit.col}`)
    }
    return lines
  }
  const lineNumbers = new Set()
  for (const hit of hits) {
    lineNumbers.add(hit.line)
    for (let offset = -context; offset <= context; offset++) {
      if (offset === 0) {
        continue
      }
      const lineNo = hit.line + offset
      if (lineNo >= 1 && lineNo <= file.lines.length) {
        lineNumbers.add(lineNo)
      }
    }
  }
  const hitsByLine = new Map()
  for (const hit of hits) {
    const list = hitsByLine.get(hit.line) ?? []
    list.push(hit)
    hitsByLine.set(hit.line, list)
  }
  for (const lineNo of [...lineNumbers].sort((a, b) => a - b)) {
    const lineHits = hitsByLine.get(lineNo)
    if (lineHits) {
      for (const hit of lineHits) {
        lines.push(
          `${file.path}:r${lineNo}:${hit.col} | ${cropLine(file.lines[lineNo - 1], hit.col, 200, lineHits.map((item) => item.keyword))}`
        )
      }
    } else {
      lines.push(`${file.path}:r${lineNo} | ${cropLine(file.lines[lineNo - 1])}`)
    }
  }
  return lines
}

export function renderSearchResult(result, options = {}) {
  const expand = options.expand ?? 'auto'
  const contextLines = options.contextLines ?? 0
  const maxChars = options.maxChars ?? 8192
  const output = []
  let size = 0
  let cut = false
  for (const file of result.files) {
    const lines = renderFileLines(file, file.hits, { expand, contextLines, maxChars, currentSize: size })
    for (const line of lines) {
      const addition = line.length + 1
      if (size + addition > maxChars) {
        cut = true
        break
      }
      output.push(line)
      size += addition
    }
    if (cut) {
      break
    }
    if (size > 0) {
      output.push('')
      size += 1
    }
  }
  while (output.length > 0 && output[output.length - 1] === '') {
    output.pop()
  }
  if (result.totalHits === 0) {
    output.push('（无命中）')
  }
  return output.join('\n')
}

export function renderCoreSearchResult(result, { maxChars }) {
  if (result.hitCount === 0 || !result.content) {
    return '（无命中）'
  }
  const output = []
  let size = 0
  let cut = false
  for (const line of result.content.split('\n')) {
    const addition = line.length + 1
    if (size + addition > maxChars) {
      cut = true
      break
    }
    output.push(line)
    size += addition
  }
  while (output.length > 0 && output[output.length - 1] === '') {
    output.pop()
  }
  if (output.length === 0) {
    return '（无命中）'
  }
  const body = output.join('\n')
  return `${body}\n${formatReportMeta({ lines: output.length, tokens: estimateTokens(body), truncated: cut })}`
}

export async function runSearch(root, options) {
  const keywords = parseKeywordsInput(options.keywords ?? options.query)
  const maxHits = optNumber(options, 'maxHits', 400, { min: 1, max: 2000 })
  const contextLines = optNumber(options, 'contextLines', 0, { min: 0, max: 3 })
  const expandRaw = optString(options, 'expand', 'auto')
  if (!['auto', 'hit', 'context'].includes(expandRaw)) {
    throw new Error('--expand 只能是 auto、hit 或 context')
  }
  const regex = optBool(options, 'regex', false)
  const caseSensitive = optBool(options, 'caseSensitive', false)
  const includeIgnored = optBool(options, 'includeIgnored', false)
  const maxChars = optNumber(options, 'maxChars', 6144, { min: 256, max: 200000 })
  const filters = loadOrCreateFilters(root, {
    refresh: optBool(options, 'refreshFilters', false),
    write: options.noFiltersWrite !== true,
    debug
  })
  const matcher = makeFilterMatcher(filters)
  debug('search', 'start search', {
    keywords,
    maxHits,
    contextLines,
    expand: expandRaw,
    filters: describeFilters(filters)
  })
  const scope = options.path ? optString(options, 'path') : ''
  assertValidRegexKeywords(keywords, regex)
  const coreResult = await runCoreTierScan({
    root,
    keywords,
    scope,
    regex,
    caseSensitive,
    expand: expandRaw,
    contextLines,
    ignorePaths: collectCoreIgnorePaths(filters)
  })
  if (coreResult.ok) {
    const formatted = formatCoreScanContent(coreResult.content, { root, keywords })
    return renderCoreSearchResult({ ...coreResult, content: formatted }, { maxChars })
  }
  if (coreResult.reason !== 'disabled') {
    debug('search', 'core tiered search unavailable, fallback to built-in renderer', {
      reason: coreResult.reason
    })
  }
  let walked
  if (options.path) {
    walked = walkForPathFilter(root, matcher, optString(options, 'path'), { includeIgnored })
  } else {
    walked = walkProjectFiles(root, matcher, { includeIgnored })
  }
  debug('search', 'walk finished', {
    files: walked.files.length,
    truncated: walked.truncated
  })
  const result = searchInFiles(root, walked.files, keywords, {
    maxHits,
    regex,
    caseSensitive
  })
  if (walked.truncated) {
    result.truncated = true
  }
  debug('search', 'search finished', {
    filesWithHits: result.files.length,
    totalHits: result.totalHits,
    truncated: result.truncated
  })
  return renderSearchResult(result, {
    expand: expandRaw,
    contextLines,
    maxChars
  })
}
