const RANGE_PATTERN = /^(?:range\s*)?\[\s*(\d+)\s*,\s*(\d+)\s*\]$/i

/** 展示范围标记（scan/search/outline 与符号/警告/去重等展示用 [s,e]；read 正文块头部与 patch 用 range[s,e]）。 */
export function formatDisplayRange(start, end) {
  return `[${start},${end}]`
}

export function formatRangeMark(start, end) {
  return `range[${start},${end}]`
}

export function parseRangeMark(value) {
  if (typeof value !== 'string') {
    return null
  }
  const matched = RANGE_PATTERN.exec(value.trim())
  if (!matched) {
    return null
  }
  const start = Number(matched[1])
  const end = Number(matched[2])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
    return null
  }
  return { start, end }
}

export function mergeRanges(ranges, { mergeAdjacent = true } = {}) {
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end)
  const merged = []
  for (const range of sorted) {
    const last = merged[merged.length - 1]
    const touch = last && (mergeAdjacent ? range.start <= last.end + 1 : range.start <= last.end)
    if (touch) {
      last.end = Math.max(last.end, range.end)
    } else {
      merged.push({ start: range.start, end: range.end })
    }
  }
  return merged
}

export function isRangeCovered(range, covered) {
  return covered.some((item) => item.start <= range.start && item.end >= range.end)
}

export function intersectRanges(a, b) {
  const start = Math.max(a.start, b.start)
  const end = Math.min(a.end, b.end)
  return end >= start ? { start, end } : null
}
