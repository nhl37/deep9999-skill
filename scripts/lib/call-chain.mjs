import { readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { debug } from './debug.mjs'
import { loadOrCreateFilters, makeFilterMatcher } from './filters.mjs'
import { isProbablyBinary, splitLines } from './fs-utils.mjs'
import { buildOutline, findSmallestSymbolAtLine } from './outline.mjs'
import { prepareOutlineContext } from './parser.mjs'
import { walkProjectFiles } from './search.mjs'

const MAX_SCAN_FILES = 4000
const MAX_FILE_BYTES = 1.5 * 1024 * 1024
const MAX_TOTAL_BYTES = 48 * 1024 * 1024
const DEFAULT_DEPTH = 2
const MAX_DEPTH = 4
const MAX_CHAIN_PATHS = 10
const MAX_CALL_LINES = 3
const MAX_NAMES_PER_LEVEL = 3
const MAX_NODES_PER_LOOKUP = 40

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function leafName(path) {
  const parts = String(path ?? '').split(' › ')
  return parts[parts.length - 1].trim()
}

function nodeKey(node) {
  return `${node.file}:${node.start}:${node.name}`
}

function nodeRef(node) {
  return `${node.file} ${node.name}[${node.start},${node.end}]`
}

function clipLine(text) {
  const trimmed = String(text ?? '').trimEnd()
  return trimmed.length > 160 ? `${trimmed.slice(0, 157)}…` : trimmed
}

/** 一次读取内的文件内容/骨架缓存；只保留含目标名的文件内容，避免整项目常驻内存。 */
function createScanner(root, matcher) {
  const { files } = walkProjectFiles(root, matcher, { maxFiles: MAX_SCAN_FILES })
  const sourceFiles = files.filter((file) => file.size > 0 && file.size <= MAX_FILE_BYTES)
  const contentCache = new Map()
  const treeCache = new Map()
  const contextCache = new Map()
  let bytes = 0
  let budgetExceeded = false

  const contentOf = (file) => {
    if (contentCache.has(file.rel)) {
      return contentCache.get(file.rel)
    }
    if (bytes > MAX_TOTAL_BYTES) {
      budgetExceeded = true
      return null
    }
    let buffer
    try {
      buffer = readFileSync(join(root, file.rel))
    } catch {
      return null
    }
    if (isProbablyBinary(buffer)) {
      contentCache.set(file.rel, null)
      return null
    }
    bytes += buffer.length
    const raw = buffer.toString('utf8')
    const content = raw.startsWith('\uFEFF') ? raw.slice(1) : raw
    contentCache.set(file.rel, content)
    return content
  }

  const treeOf = async (file, content) => {
    if (treeCache.has(file.rel)) {
      return treeCache.get(file.rel)
    }
    const ext = extname(file.rel).toLowerCase()
    let ctx = contextCache.get(ext)
    if (!ctx) {
      ctx = await prepareOutlineContext(root, { extensions: [ext] })
      contextCache.set(ext, ctx)
    }
    const tree = buildOutline(file.rel, content, { treeSitter: ctx.treeSitter })
    treeCache.set(file.rel, tree)
    return tree
  }

  /** 按标识符边界查找 name 的调用点，并映射到所在最小符号。 */
  const lookupCallers = async (name, exclude) => {
    const pattern = new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`)
    const seen = new Map()
    const nodes = []
    for (const file of sourceFiles) {
      if (nodes.length >= MAX_NODES_PER_LOOKUP) {
        break
      }
      const content = contentOf(file)
      if (!content || !content.includes(name)) {
        continue
      }
      const lines = splitLines(content)
      const hitLines = []
      for (let index = 0; index < lines.length; index++) {
        if (pattern.test(lines[index])) {
          hitLines.push(index + 1)
        }
      }
      if (hitLines.length === 0) {
        continue
      }
      let tree
      try {
        tree = await treeOf(file, content)
      } catch (error) {
        debug('call-chain', 'outline failed', { path: file.rel, reason: String(error) })
        continue
      }
      if (!tree || tree.flat.length === 0) {
        continue
      }
      for (const line of hitLines) {
        const node = findSmallestSymbolAtLine(tree, line)
        if (!node) {
          continue
        }
        if (exclude && file.rel === exclude.file && node.start === exclude.start) {
          continue
        }
        const key = nodeKey({ file: file.rel, start: node.start, name: node.path })
        let entry = seen.get(key)
        if (!entry) {
          entry = { file: file.rel, name: node.path, start: node.start, end: node.end, callLines: [] }
          seen.set(key, entry)
          nodes.push(entry)
        }
        if (entry.callLines.length < MAX_CALL_LINES) {
          entry.callLines.push({ line, text: clipLine(lines[line - 1] ?? '') })
        }
        if (nodes.length >= MAX_NODES_PER_LOOKUP) {
          break
        }
      }
    }
    return nodes
  }

  return { lookupCallers, budgetExceeded: () => budgetExceeded, scanned: () => sourceFiles.length }
}

/** 从目标符号向上查找调用方（默认只取 1 层直接调用方），返回渲染好的调用方行及调用行号与内容（不含当前符号）。 */
export async function buildCallChain(root, target, options = {}) {
  const depth = Math.max(1, Math.min(MAX_DEPTH, options.depth ?? DEFAULT_DEPTH))
  const filters = loadOrCreateFilters(root, { write: false, debug })
  const scanner = createScanner(root, makeFilterMatcher(filters))
  const rootNode = { file: target.file, name: target.name, start: target.start, end: target.end }
  const visited = new Set([nodeKey(rootNode)])
  const rootBranch = { node: rootNode, children: [] }
  let frontier = [rootBranch]

  for (let level = 1; level < depth; level++) {
    const next = []
    const queried = new Set()
    for (const branch of frontier) {
      const name = leafName(branch.node.name)
      if (!name || queried.has(name)) {
        continue
      }
      if (queried.size >= MAX_NAMES_PER_LEVEL) {
        break
      }
      queried.add(name)
      const callers = await scanner.lookupCallers(name, rootNode)
      for (const node of callers) {
        const key = nodeKey(node)
        if (visited.has(key)) {
          continue
        }
        visited.add(key)
        const child = { node, children: [] }
        branch.children.push(child)
        next.push(child)
      }
    }
    if (next.length === 0) {
      break
    }
    frontier = next
  }

  const paths = []
  let truncated = false
  let pathLimitHit = false
  const walk = (branch, path) => {
    if (branch.children.length === 0 || path.length >= MAX_DEPTH) {
      paths.push(path)
      if (branch.children.length > 0) {
        truncated = true
      }
      return
    }
    for (const child of branch.children) {
      if (paths.length >= MAX_CHAIN_PATHS) {
        truncated = true
        pathLimitHit = true
        return
      }
      walk(child, [...path, child.node])
    }
  }
  walk(rootBranch, [rootNode])

  const lines = paths
    .filter((path) => path.length > 1)
    .map((path) =>
      path
        .slice(1)
        .flatMap((node) => [
          `      ${nodeRef(node)}`,
          ...node.callLines.map((hit) => `        ${hit.line} | ${hit.text}`)
        ])
        .join('\n')
    )
  if (truncated && lines.length > 0) {
    lines.push(
      pathLimitHit
        ? `提示：调用方超过 ${MAX_CHAIN_PATHS} 个，已截断，仅显示前 ${MAX_CHAIN_PATHS} 个`
        : '提示：调用链达到最大深度，已截断'
    )
  }
  debug('call-chain', 'chain built', {
    target: nodeRef(rootNode),
    scanned: scanner.scanned(),
    paths: lines.length,
    truncated,
    budgetExceeded: scanner.budgetExceeded()
  })
  return { lines, scanned: scanner.scanned(), budgetExceeded: scanner.budgetExceeded() }
}
