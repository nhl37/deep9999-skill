import { extname } from 'node:path'
import { debug } from './debug.mjs'
import { splitLines } from './fs-utils.mjs'

export const WHOLE_FILE_SYMBOL = '$file$'
export const WHOLE_FILE_ALIAS = '*'

// 双引号包裹 "$file$" 时，shell 可能把 $file 当作变量展开，CLI 只收到 "$" 或 "$file"；
// 仅在没有真实符号命中时把这些变形视为整份文件引用。
const SHELL_MANGLED_WHOLE_FILE_REFS = new Set(['$', '$file', 'file$', '$files'])

const PYTHON_EXTENSIONS = new Set(['.py'])
const COMPILER_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])
const BRACE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs',
  '.java', '.kt', '.kts', '.groovy', '.scala',
  '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.go', '.rs',
  '.php', '.swift', '.dart', '.vue', '.svelte'
])

const CONTROL_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'try', 'else', 'do', 'return',
  'new', 'throw', 'case', 'super', 'this', 'assert', 'synchronized', 'with',
  'await', 'yield', 'when', 'match', 'finally'
])

export function isWholeFileSymbolRef(symbol) {
  return symbol === WHOLE_FILE_SYMBOL || symbol === WHOLE_FILE_ALIAS
}

function isShellMangledWholeFileRef(symbol) {
  return SHELL_MANGLED_WHOLE_FILE_REFS.has(symbol)
}

function extensionOf(filePath) {
  return extname(String(filePath)).toLowerCase()
}

export function needsOutlineCompiler(filePath) {
  return COMPILER_EXTENSIONS.has(extensionOf(filePath))
}

function lineOf(sourceFile, ts, position) {
  return sourceFile.getLineAndCharacterOfPosition(position).line + 1
}

function declarationText(ts, sourceFile, node) {
  try {
    const text = node.getText(sourceFile).split(/\r?\n/)[0].trim()
    return text.length > 160 ? `${text.slice(0, 160)}…` : text
  } catch {
    return undefined
  }
}

function nameText(ts, sourceFile, nameNode) {
  if (!nameNode) {
    return null
  }
  if (ts.isIdentifier(nameNode) || ts.isPrivateIdentifier(nameNode) || ts.isStringLiteral(nameNode)) {
    return nameNode.getText(sourceFile)
  }
  return null
}

function collectTypeScriptSymbols(ts, filePath, content) {
  const ext = extensionOf(filePath)
  const scriptKind =
    ext === '.tsx'
      ? ts.ScriptKind.TSX
      : ext === '.jsx'
        ? ts.ScriptKind.JSX
        : ext === '.js' || ext === '.mjs' || ext === '.cjs'
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind)
  const symbols = []
  const add = (node, kind, name) => {
    if (!name) {
      return
    }
    const start = lineOf(sourceFile, ts, node.getStart(sourceFile))
    const end = Math.max(start, lineOf(sourceFile, ts, node.getEnd()))
    symbols.push({
      kind,
      name,
      start,
      end,
      detail: declarationText(ts, sourceFile, node)
    })
  }
  const addMembers = (node) => {
    for (const member of node.members ?? []) {
      if (
        ts.isMethodDeclaration(member) ||
        ts.isMethodSignature(member) ||
        ts.isGetAccessorDeclaration(member) ||
        ts.isSetAccessorDeclaration(member)
      ) {
        add(member, 'method', nameText(ts, sourceFile, member.name))
      } else if (ts.isConstructorDeclaration(member)) {
        add(member, 'method', 'constructor')
      } else if (ts.isPropertyDeclaration(member) || ts.isPropertySignature(member)) {
        add(member, 'property', nameText(ts, sourceFile, member.name))
      }
    }
  }
  for (const node of sourceFile.statements) {
    if (ts.isFunctionDeclaration(node)) {
      add(node, 'function', nameText(ts, sourceFile, node.name))
    } else if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) {
      add(node, 'class', nameText(ts, sourceFile, node.name))
      addMembers(node)
    } else if (ts.isEnumDeclaration(node)) {
      add(node, 'class', nameText(ts, sourceFile, node.name))
    } else if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        const name = nameText(ts, sourceFile, declaration.name)
        if (!name) {
          continue
        }
        const init = declaration.initializer
        if (
          init &&
          (ts.isArrowFunction(init) || ts.isFunctionExpression(init))
        ) {
          add(declaration, 'function', name)
        } else {
          add(declaration, 'field', name)
        }
      }
    }
  }
  return symbols
}

function stripCodeLines(lines) {
  let inBlockComment = false
  return lines.map((line) => {
    let out = ''
    let quote = null
    for (let index = 0; index < line.length; index++) {
      const char = line[index]
      const next = line[index + 1]
      if (inBlockComment) {
        if (char === '*' && next === '/') {
          inBlockComment = false
          index++
        }
        continue
      }
      if (quote) {
        if (char === '\\') {
          index++
          continue
        }
        if (char === quote) {
          quote = null
        }
        continue
      }
      if (char === '/' && next === '/') {
        break
      }
      if (char === '/' && next === '*') {
        inBlockComment = true
        index++
        continue
      }
      if (char === '"' || char === "'" || char === '`') {
        quote = char
        out += ' '
        continue
      }
      out += char
    }
    return out
  })
}

function declarationPatternFor(code) {
  let match = /^\s*(?:(?:export|default|abstract|public|private|protected|static|final|sealed|data|open|internal|partial)\s+)*(class|interface|enum|record|struct)\s+([A-Za-z_$][\w$]*)/.exec(code)
  if (match) {
    return { kind: 'class', name: match[2] }
  }
  match = /^\s*(?:(?:export|default|async|public|private|protected|static|override|inline|suspend|external)\s+)*function\s+([A-Za-z_$][\w$]*)/.exec(code)
  if (match) {
    return { kind: 'function', name: match[1] }
  }
  match = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.exec(code)
  if (match) {
    return { kind: 'function', name: match[1] }
  }
  match = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?function\b/.exec(code)
  if (match) {
    return { kind: 'function', name: match[1] }
  }
  if (!code.includes('{')) {
    return null
  }
  match = /^\s*(?:(?:public|private|protected|static|final|abstract|synchronized|native|default|override|async|readonly|virtual|internal|sealed)\s+)*(?:<[^>]+>\s*)?(?:[\w$<>\[\],.?]+\s+)?([A-Za-z_$][\w$]*)\s*\([^;{}]*\)\s*(?:throws\s+[\w$.,\s]+)?(?::\s*[^{]+)?\{/.exec(code)
  if (match && !CONTROL_KEYWORDS.has(match[1]) && !/^\s*async\s*\(/.test(code)) {
    return { kind: 'method', name: match[1] }
  }
  return null
}

function collectBraceSymbols(filePath, content) {
  const lines = splitLines(content)
  const cleaned = stripCodeLines(lines)
  const before = new Array(lines.length).fill(0)
  const after = new Array(lines.length).fill(0)
  let depth = 0
  for (let index = 0; index < lines.length; index++) {
    before[index] = depth
    let delta = 0
    for (const char of cleaned[index]) {
      if (char === '{') {
        delta++
      } else if (char === '}') {
        delta--
      }
    }
    depth = Math.max(0, depth + delta)
    after[index] = depth
  }
  const findEnd = (startLine, openLine, baseDepth) => {
    if (after[openLine] <= baseDepth) {
      return openLine
    }
    for (let line = openLine + 1; line < lines.length; line++) {
      if (after[line] <= baseDepth) {
        return line
      }
    }
    return Math.max(openLine, lines.length - 1)
  }
  const symbols = []
  for (let index = 0; index < lines.length; index++) {
    const code = cleaned[index]
    if (!code.trim()) {
      continue
    }
    const decl = declarationPatternFor(code)
    if (!decl) {
      continue
    }
    let openLine = index
    if (!code.includes('{')) {
      openLine = -1
      for (let probe = index + 1; probe <= Math.min(lines.length - 1, index + 5); probe++) {
        const probeCode = cleaned[probe]
        if (!probeCode.trim()) {
          continue
        }
        if (probeCode.includes('{')) {
          openLine = probe
          break
        }
        if (probeCode.includes(';') || probeCode.includes('}')) {
          break
        }
      }
    }
    let end = index
    if (openLine >= 0) {
      end = findEnd(index, openLine, before[openLine])
    }
    if (end < index) {
      end = index
    }
    symbols.push({
      kind: decl.kind,
      name: decl.name,
      start: index + 1,
      end: end + 1,
      detail: lines[index].trim().slice(0, 160)
    })
  }
  return symbols
}

function indentWidth(line) {
  let width = 0
  for (const char of line) {
    if (char === ' ') {
      width++
    } else if (char === '\t') {
      width += 4
    } else {
      break
    }
  }
  return width
}

function collectPythonSymbols(filePath, content) {
  const lines = splitLines(content)
  const symbols = []
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (!line.trim() || line.trim().startsWith('#')) {
      continue
    }
    const match = /^(\s*)(?:(?:async)\s+)?def\s+([A-Za-z_]\w*)|^(\s*)class\s+([A-Za-z_]\w*)/.exec(line)
    if (!match) {
      continue
    }
    const kind = match[2] ? 'function' : 'class'
    const name = match[2] || match[4]
    const baseIndent = indentWidth(line)
    let endIndex = index
    for (let probe = index + 1; probe < lines.length; probe++) {
      const probeLine = lines[probe]
      if (!probeLine.trim() || probeLine.trim().startsWith('#')) {
        continue
      }
      if (indentWidth(probeLine) <= baseIndent) {
        break
      }
      endIndex = probe
    }
    symbols.push({
      kind,
      name,
      start: index + 1,
      end: endIndex + 1,
      detail: line.trim().slice(0, 160)
    })
  }
  return symbols
}

function buildTree(path, symbols) {
  const ordered = symbols
    .map((symbol, index) => ({ symbol, index }))
    .sort(
      (a, b) =>
        a.symbol.start - b.symbol.start ||
        b.symbol.end - a.symbol.end ||
        a.index - b.index
    )
  const roots = []
  const flat = []
  const stack = []
  for (const item of ordered) {
    const symbol = item.symbol
    while (stack.length > 0) {
      const top = stack[stack.length - 1]
      const sameRange = top.start === symbol.start && top.end === symbol.end
      const contains = top.start <= symbol.start && top.end >= symbol.end && !sameRange
      if (contains) {
        break
      }
      stack.pop()
    }
    const parent = stack[stack.length - 1] ?? null
    const node = {
      ...symbol,
      parent,
      children: [],
      depth: parent ? parent.depth + 1 : 0,
      path: parent ? `${parent.path} › ${symbol.name}` : symbol.name
    }
    if (parent) {
      parent.children.push(node)
    } else {
      roots.push(node)
    }
    flat.push(node)
    stack.push(node)
  }
  return { path, totalLines: 0, roots, flat }
}

export function buildOutline(path, content, options = {}) {
  const ext = extensionOf(path)
  let symbols = []
  let engine = 'lightweight'
  const parsed = options.treeSitter?.parse(path, content)
  if (parsed) {
    symbols = parsed
    engine = 'tree-sitter'
  } else if (PYTHON_EXTENSIONS.has(ext)) {
    symbols = collectPythonSymbols(path, content)
  } else if (COMPILER_EXTENSIONS.has(ext) || BRACE_EXTENSIONS.has(ext)) {
    symbols = collectBraceSymbols(path, content)
  }
  const tree = buildTree(path, symbols)
  const lines = splitLines(content)
  tree.totalLines = lines.length
  tree.lines = lines
  tree.engine = engine
  return tree
}

function symbolCandidates(flat, limit = 20) {
  return flat
    .slice(0, limit)
    .map((node) => `${node.path} [${node.start},${node.end}]`)
    .join('\n')
}

function keywordFallbackSnippet(lines, keyword, path, maxHits = 12) {
  if (!lines?.length || !keyword) return ''
  const needle = keyword.toLowerCase()
  const show = new Set()
  let hits = 0
  let truncated = false
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].toLowerCase().includes(needle)) continue
    hits++
    if (hits > maxHits) {
      truncated = true
      break
    }
    const lineNo = i + 1
    for (let offset = -1; offset <= 1; offset++) {
      const n = lineNo + offset
      if (n >= 1 && n <= lines.length) show.add(n)
    }
  }
  if (!show.size) return ''
  const prefix = path ? `${path}:` : ''
  const out = [
    `按关键字「${keyword}」检索到的内容（上下各 1 行）：`,
    ...[...show].sort((a, b) => a - b).map((n) => `${prefix}r${n} | ${lines[n - 1]}`)
  ]
  if (truncated) out.push(`（仅显示前 ${maxHits} 处匹配）`)
  return out.join('\n')
}

function resolveFromCandidates(candidates, input, flat, keywordSnippet = '') {
  if (candidates.length === 1) {
    const node = candidates[0]
    return { ok: true, wholeFile: false, node, range: { start: node.start, end: node.end } }
  }
  if (candidates.length > 1) {
    return {
      ok: false,
      error: [
        `符号「${input}」匹配到 ${candidates.length} 个候选，请写完整路径：`,
        ...candidates.slice(0, 15).map((node) => `- ${node.path} [${node.start},${node.end}]`)
      ].join('\n'),
      candidates
    }
  }
  const hint = input.includes('$')
    ? ' 提示：整份文件请用单引号传 --symbol \'$file$\' 或 --whole，避免 shell 展开 $file。'
    : ''
  return {
    ok: false,
    error: `未找到符号「${input}」。${flat.length ? `可用符号：\n${symbolCandidates(flat)}` : '当前文件没有解析到符号。'}${hint}${keywordSnippet ? `\n${keywordSnippet}` : ''}`,
    candidates: []
  }
}

// scan/search 输出的中文类型标签与 node.kind 的对应关系；同时兼容英文 kind。
const SYMBOL_KIND_LABELS = {
  '类': 'class',
  '方法': 'method',
  '函数': 'function',
  '常量': 'field',
  '属性': 'property',
  '章节': 'section',
  '构造': 'constructor',
  class: 'class',
  method: 'method',
  function: 'function',
  field: 'field',
  property: 'property',
  section: 'section',
  constructor: 'constructor'
}

/** 归一化 AI 可能直接粘贴进 --symbol 的各种写法：
 *  「函数 foo [1,3]」「- foo [1,3]」「Class › method」、
 *  read 首行「文件：... range[1,3]（...；符号：foo；...）」等。 */
function parseSymbolInput(input) {
  let raw = String(input ?? '').trim()
  const headerSymbol = raw.match(/符号：\s*([^；)）]+)/)
  if (headerSymbol) {
    raw = headerSymbol[1].trim()
  }
  raw = raw
    .replace(/^[-*•]\s+/, '')
    .replace(/^["'`]|["'`]$/g, '')
    .replace(/[。.,，;；]+$/, '')
    .replace(/(?:range\s*)?\[\s*\d+\s*,\s*\d+\s*\]\s*$/i, '')
    .replace(/[。.,，;；]+$/, '')
    .trim()
  let kind = null
  const labelMatch = raw.match(
    /^(类|方法|函数|常量|属性|章节|构造|class|method|function|field|property|section|constructor)\s+(.+)$/i
  )
  if (labelMatch) {
    kind = SYMBOL_KIND_LABELS[labelMatch[1].toLowerCase()] ?? null
    raw = labelMatch[2].trim()
  }
  return { symbol: raw, kind }
}

function normalizeSymbolPath(symbol) {
  if (!/[.>]/.test(symbol)) {
    return symbol
  }
  return symbol
    .replace(/\s*->\s*/g, ' › ')
    .replace(/\s*>\s*/g, ' › ')
    .replace(/\s*\.\s*/g, ' › ')
    .replace(/\s*›\s*/g, ' › ')
}

export function resolveSymbolRef(tree, input) {
  const original = String(input ?? '').trim()
  if (isWholeFileSymbolRef(original)) {
    return { ok: true, wholeFile: true, node: null, range: { start: 1, end: tree.totalLines } }
  }
  if (!original) {
    return { ok: false, error: 'symbol 不能为空；请指定具体符号，整读可用 --whole', candidates: [] }
  }
  const { symbol, kind } = parseSymbolInput(original)
  if (isWholeFileSymbolRef(symbol)) {
    return { ok: true, wholeFile: true, node: null, range: { start: 1, end: tree.totalLines } }
  }
  const targets = [symbol]
  const aliased = normalizeSymbolPath(symbol)
  if (aliased !== symbol) {
    targets.push(aliased)
  }
  const matchTarget = (target, matchKind) => {
    const pool = matchKind ? tree.flat.filter((node) => node.kind === matchKind) : tree.flat
    const exact = pool.filter((node) => node.path === target)
    if (exact.length > 0) {
      return exact
    }
    return pool.filter(
      (node) =>
        node.path.endsWith(` › ${target}`) ||
        node.name === target
    )
  }
  let candidates = []
  for (const target of targets) {
    if (!target) {
      continue
    }
    if (kind) {
      candidates = matchTarget(target, kind)
      if (candidates.length > 0) {
        break
      }
    }
    candidates = matchTarget(target, null)
    if (candidates.length > 0) {
      break
    }
  }
  const keyword = symbol.includes(' › ') ? symbol.split(' › ').pop().trim() : symbol
  const keywordSnippet = candidates.length === 0
    ? keywordFallbackSnippet(tree.lines, keyword, tree.path)
    : ''
  const resolved = resolveFromCandidates(candidates, original, tree.flat, keywordSnippet)
  if (!resolved.ok && isShellMangledWholeFileRef(symbol)) {
    return { ok: true, wholeFile: true, node: null, range: { start: 1, end: tree.totalLines } }
  }
  return resolved
}

export function findSmallestSymbolAtLine(tree, line) {
  let best = null
  for (const node of tree.flat) {
    if (node.start <= line && line <= node.end) {
      if (
        !best ||
        node.end - node.start < best.end - best.start ||
        (node.end - node.start === best.end - best.start && node.depth > best.depth)
      ) {
        best = node
      }
    }
  }
  return best
}

const KIND_DISPLAY_LABELS = {
  class: '类',
  method: '方法',
  function: '函数',
  field: '常量',
  property: '属性',
  section: '章节',
  constructor: '构造'
}

/** 骨架树节点：顶头 L 层级 + 中文种类 + 名称 + [s,e]，不重复贴声明行。 */
export function formatOutlineNode(node) {
  const kind = KIND_DISPLAY_LABELS[node.kind] ?? node.kind
  return `L${node.depth + 2} ${kind} ${node.name} [${node.start},${node.end}]`
}

export function renderOutline(tree) {
  const lines = []
  lines.push(`L1 ${tree.path}（共 ${tree.totalLines} 行；骨架来源：${tree.engine}）`)
  if (tree.flat.length === 0) {
    lines.push(`（未解析到符号；可用 --whole 或 --symbol '$file$[s,e]' 读取正文）`)
    return lines.join('\n')
  }
  const walk = (nodes) => {
    for (const node of nodes) {
      lines.push(formatOutlineNode(node))
      walk(node.children)
    }
  }
  walk(tree.roots)
  return lines.join('\n')
}
