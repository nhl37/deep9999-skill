import { debug } from './debug.mjs'
import { optBool, optNumber, optString } from './args.mjs'
import { loadOrCreateFilters, makeFilterMatcher } from './filters.mjs'
import { walkProjectFiles } from './search.mjs'

function compareNames(a, b) {
  return a.localeCompare(b, 'zh-CN', { numeric: true, sensitivity: 'base' })
}

function normalizedPath(path) {
  return String(path ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.(?:\/|$)/, '')
    .replace(/^\/+|\/+$/g, '')
    .trim()
}

function buildTreeLines(files) {
  const rootNode = { dirs: new Map(), files: [] }
  for (const file of files) {
    const parts = file.rel.split('/').filter(Boolean)
    if (parts.length === 0) {
      continue
    }
    let node = rootNode
    for (let index = 0; index < parts.length - 1; index++) {
      const dir = parts[index]
      if (!node.dirs.has(dir)) {
        node.dirs.set(dir, { dirs: new Map(), files: [] })
      }
      node = node.dirs.get(dir)
    }
    node.files.push(parts[parts.length - 1])
  }
  const lines = ['./']
  const render = (node, depth) => {
    const indent = '  '.repeat(depth)
    for (const dir of [...node.dirs.keys()].sort(compareNames)) {
      lines.push(`${indent}${dir}/`)
      render(node.dirs.get(dir), depth + 1)
    }
    for (const name of [...node.files].sort(compareNames)) {
      lines.push(`${indent}${name}`)
    }
  }
  render(rootNode, 1)
  return lines
}

function selectSubtree(tree, rawPrefix) {
  const prefix = normalizedPath(rawPrefix)
  if (!prefix) {
    return tree
  }
  const picked = []
  const parts = []
  let baseIndent = -1
  for (const line of tree) {
    const indent = line.length - line.trimStart().length
    const name = line.trim()
    if (!name) {
      continue
    }
    if (name === './') {
      parts.length = 0
      continue
    }
    const depth = Math.floor(indent / 2)
    parts.length = depth
    const isDir = name.endsWith('/')
    parts[depth - 1] = isDir ? name.slice(0, -1) : name
    const full = parts.join('/')
    if (full !== prefix && !full.startsWith(`${prefix}/`)) {
      continue
    }
    if (baseIndent < 0) {
      baseIndent = indent
    }
    picked.push(line.slice(baseIndent))
  }
  return picked
}

function clipDepth(picked, maxDepth) {
  if (!picked.length || maxDepth <= 0) {
    return { lines: picked, clipped: false }
  }
  const baseIndent = picked[0].length - picked[0].trimStart().length
  const entries = picked.map((line, index) => ({
    line,
    index,
    depth: (line.length - line.trimStart().length - baseIndent) / 2
  }))
  const counts = new Map()
  const childNames = new Map()
  const childCounts = new Map()
  const stack = []
  for (const entry of entries) {
    const name = entry.line.trim()
    const isDir = name.endsWith('/') || name === './'
    while (stack.length && stack[stack.length - 1].depth >= entry.depth) {
      stack.pop()
    }
    const parent = stack[stack.length - 1]
    if (parent) {
      childCounts.set(parent.index, (childCounts.get(parent.index) ?? 0) + 1)
      const preview = childNames.get(parent.index) ?? []
      if (preview.length < 4) {
        preview.push(name)
      }
      childNames.set(parent.index, preview)
    }
    if (isDir) {
      stack.push({ depth: entry.depth, index: entry.index })
    } else {
      for (const item of stack) {
        counts.set(item.index, (counts.get(item.index) ?? 0) + 1)
      }
    }
  }
  const lines = []
  let clipped = false
  let foldDepth = -1
  for (const entry of entries) {
    if (foldDepth >= 0) {
      if (entry.depth > foldDepth) {
        clipped = true
        continue
      }
      foldDepth = -1
    }
    const name = entry.line.trim()
    const isDir = name.endsWith('/') || name === './'
    if (isDir && entry.depth >= maxDepth) {
      const total = counts.get(entry.index) ?? 0
      const preview = childNames.get(entry.index) ?? []
      const childTotal = childCounts.get(entry.index) ?? 0
      const previewText = preview.length
        ? `：${preview.join('、')}${childTotal > preview.length ? '…' : ''}`
        : ''
      lines.push(`${entry.line.trimEnd()}${total ? ` (${total} 个文件${previewText})` : ''}`)
      foldDepth = entry.depth
      clipped = true
      continue
    }
    lines.push(entry.line)
  }
  return { lines, clipped }
}

const MAX_STRUCTURE_LINES = 5000
const MAX_STRUCTURE_CHARS = 60000

export function runStructure(root, options = {}) {
  const filters = loadOrCreateFilters(root, {
    refresh: optBool(options, 'refreshFilters', false),
    write: options.noFiltersWrite !== true,
    debug
  })
  const matcher = makeFilterMatcher(filters)
  const walked = walkProjectFiles(root, matcher, {
    includeIgnored: optBool(options, 'includeIgnored', false)
  })
  const maxDepth = optNumber(options, 'depth', 2, { min: 0, max: 100 })
  const offset = optNumber(options, 'offset', 0, { min: 0, max: 1000000 })
  const limit = optNumber(options, 'limit', 400, { min: 1, max: 1000 })
  const scope = normalizedPath(optString(options, 'path', ''))
  debug('structure', 'walk finished', {
    files: walked.files.length,
    truncated: walked.truncated,
    scope,
    maxDepth
  })

  const tree = buildTreeLines(walked.files)
  const picked = selectSubtree(tree, scope)
  if (!picked.length) {
    return `没有找到 ${scope ? `目录 ${scope}` : '文件清单'}。可省略 path 查看全量清单，或用 search / filters 确认路径与过滤规则。`
  }
  const folded = clipDepth(picked, maxDepth)
  const view = folded.lines
  const start = offset
  const count = Math.max(1, Math.min(MAX_STRUCTURE_LINES, limit))
  if (start >= view.length) {
    return `清单共 ${view.length} 行（${scope || '项目根'}），offset 已超出范围。`
  }
  const end = Math.min(view.length, start + count)
  const output = [
    `项目文件清单（${scope || '项目根'}）：共 ${view.length} 行，返回第 ${start + 1}-${end} 行`,
    '--------------------',
    ...view.slice(start, end)
  ]
  if (end < view.length) {
    output.push(`...还有 ${view.length - end} 行，可继续指定 offset=${end} 获取。`)
  }
  if (folded.clipped) {
    output.push(
      `（只展开到第 ${maxDepth} 层，带「(N 个文件)」的目录未展开。要看里面就再指定 path 到该目录，或加大 depth。）`
    )
  }
  if (walked.truncated) {
    output.push('（文件遍历达到上限，清单可能不完整；可先指定 path 缩小范围。）')
  }
  debug('structure', 'tree rendered', {
    total: view.length,
    start,
    end,
    clipped: folded.clipped
  })
  return output.join('\n').slice(0, MAX_STRUCTURE_CHARS)
}
