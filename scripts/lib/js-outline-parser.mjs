// 纯 JS 符号解析器：无需任何二进制 wasm，输出与 tree-sitter 路径一致的
// { kind, name, start, end, detail } 扁平符号数组，供 buildOutline/buildTree 构建层级。
import { extname } from 'node:path'
import { splitLines } from './fs-utils.mjs'

const SUPPORTED_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.java', '.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hxx',
  '.cs', '.go', '.rs', '.kt', '.kts', '.php', '.rb', '.swift', '.m', '.mm',
  '.html', '.htm', '.css', '.json', '.dart', '.toml', '.yaml', '.yml',
  '.erb', '.ejs', '.sh', '.bash', '.sql', '.md', '.vue', '.svelte', '.groovy', '.scala'
])

const INDENT_EXTENSIONS = new Set(['.py', '.yaml', '.yml', '.toml'])
const DATA_EXTENSIONS = new Set(['.json', '.yaml', '.yml', '.toml'])
const HASH_COMMENT_EXTENSIONS = new Set(['.py', '.rb', '.sh', '.bash', '.yaml', '.yml', '.toml', '.md'])
const HTML_EXTENSIONS = new Set(['.html', '.htm', '.vue', '.svelte', '.erb', '.ejs'])
const CSS_EXTENSIONS = new Set(['.css'])

const CONTROL_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'try', 'else', 'do', 'return',
  'new', 'throw', 'case', 'super', 'this', 'assert', 'synchronized', 'with',
  'await', 'yield', 'when', 'match', 'finally', 'typeof', 'delete', 'void',
  'import', 'export', 'from', 'package', 'using', 'include', 'const', 'let', 'var'
])

const MODIFIERS = '(?:export|default|abstract|public|private|protected|static|final|sealed|data|open|internal|partial|override|inline|suspend|external|async|readonly|virtual|native|synchronized|const|let|var|declare|unsafe|mut|pub|func|fn|def|type|class|interface|enum|struct|record|trait|namespace|module|protocol|actor|extension|impl|object|enum\\s+class|nonlocal|global)\\b'

const CLASS_PATTERNS = [
  new RegExp(`^\\s*(?:${MODIFIERS}\\s+|@\\w+\\s+)*(class|interface|enum|record|struct|trait|namespace|module|protocol|actor|extension|object)\\s+([A-Za-z_$][\\w$]*)`),
  /^\s*(?:pub\s+)?type\s+([A-Za-z_$][\w$]*)\s+(?:struct|interface|enum|trait)\b/
]

const FUNCTION_PATTERNS = [
  new RegExp(`^\\s*(?:${MODIFIERS}\\s+|<[^>{}]+>\\s+)*function\\s+\\*?\\s*([A-Za-z_$][\\w$]*)`),
  /^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_$][\w$]*)\s*[<(]/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?function\b/,
  /^\s*(?:pub\s+)?func\s+([A-Za-z_$][\w$]*)\s*\(/
]

const GO_METHOD_PATTERN = /^\s*func\s*\(\s*(?:[A-Za-z_$][\w$]*\s+)?\*?\s*([A-Za-z_$][\w$.]*)\s*\)\s*([A-Za-z_$][\w$]*)\s*\(/

const FIELD_PATTERNS = [
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/,
  /^\s*(?:public|private|protected|static|final|readonly|internal|pub)\s+(?:[\w$<>\[\],.?\s]+\s+)?([A-Za-z_$][\w$]*)\s*(?:=|;|:|\{|$)/
]

const IDENTIFIER = '[A-Za-z_$][\\w$]*'
const METHOD_PATTERN = new RegExp(
  `^\\s*(?:${MODIFIERS}\\s+|<[^>{}]+>\\s+)*(?:[\\w$<>\\[\\],.?*&]+\\s+)?(${IDENTIFIER})\\s*\\([^;{}]*\\)\\s*(?:throws\\s+[\\w$.,\\s]+)?(?::\\s*[^{]+)?\\{`
)

const DECLARATIVE_PATTERNS = [
  /^\s*([A-Za-z_$][\w$-]*)\s*:\s*(?:\{|\(|\[|$)/,
  /^\s*([A-Za-z_$][\w$-]*)\s*=\s*(?:\{|\(|\[|$)/,
  /^\s*\[\s*([A-Za-z_$][\w$-]*)\s*\]/,
  /^\s*"([^"]+)"\s*:\s*(?:\{|\(|\[|"|\d|true|false|null)/
]

function indentWidth(line) {
  let width = 0
  for (const char of line) {
    if (char === ' ') width += 1
    else if (char === '\t') width += 4
    else break
  }
  return width
}

/** 跨行状态机清洗注释与字面量，保留行列位置；被清洗内容替换为空格。 */
function cleanLines(lines, ext) {
  const hashComments = HASH_COMMENT_EXTENSIONS.has(ext)
  const tripleQuotes = ext === '.py'
  let inBlockComment = false
  let quote = null
  let triple = false
  return lines.map((line) => {
    let out = ''
    for (let index = 0; index < line.length; index++) {
      const char = line[index]
      const next = line[index + 1]
      if (inBlockComment) {
        if (char === '*' && next === '/') {
          inBlockComment = false
          out += '  '
          index++
        } else {
          out += char === '\n' ? '\n' : ' '
        }
        continue
      }
      if (quote) {
        if (triple) {
          if (line.slice(index, index + 3) === quote) {
            out += '   '
            index += 2
            quote = null
            triple = false
          } else {
            out += char === '\n' ? '\n' : ' '
          }
          continue
        }
        if (char === '\\') {
          out += '  '
          index++
          continue
        }
        if (char === quote) {
          out += ' '
          quote = null
        } else {
          out += ' '
        }
        continue
      }
      if (char === '/' && next === '*') {
        inBlockComment = true
        out += '  '
        index++
        continue
      }
      if (char === '/' && next === '/') {
        break
      }
      if (hashComments && char === '#') {
        break
      }
      if (tripleQuotes && (line.slice(index, index + 3) === '"""' || line.slice(index, index + 3) === "'''")) {
        quote = line.slice(index, index + 3)
        triple = true
        out += '   '
        index += 2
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

function braceDepths(cleaned) {
  const before = new Array(cleaned.length).fill(0)
  const after = new Array(cleaned.length).fill(0)
  let depth = 0
  for (let index = 0; index < cleaned.length; index++) {
    before[index] = depth
    let delta = 0
    for (const char of cleaned[index]) {
      if (char === '{' || char === '(' || char === '[') delta++
      else if (char === '}' || char === ')' || char === ']') delta--
    }
    depth = Math.max(0, depth + delta)
    after[index] = depth
  }
  return { before, after }
}

function findBraceEnd(index, cleaned, before, after) {
  const base = before[index]
  let openLine = -1
  for (let probe = index; probe <= Math.min(cleaned.length - 1, index + 8); probe++) {
    if (!cleaned[probe].trim()) continue
    if (cleaned[probe].includes('{')) {
      openLine = probe
      break
    }
    if (cleaned[probe].includes(';') || cleaned[probe].includes('}')) break
  }
  if (openLine < 0 || after[openLine] <= base) return index
  for (let line = openLine + 1; line < cleaned.length; line++) {
    if (after[line] <= base) return line
  }
  return cleaned.length - 1
}

function findIndentEnd(index, lines, cleaned, baseIndent) {
  let end = index
  for (let probe = index + 1; probe < lines.length; probe++) {
    if (!cleaned[probe].trim()) continue
    if (indentWidth(lines[probe]) <= baseIndent) break
    end = probe
  }
  return end
}

function matchFirst(patterns, code) {
  for (const pattern of patterns) {
    const match = pattern.exec(code)
    if (match) return match
  }
  return null
}

function declarationOf(code, ext, insideClass) {
  const goMethod = GO_METHOD_PATTERN.exec(code)
  if (goMethod) {
    return { kind: 'method', name: goMethod[2] }
  }
  const typeMatch = CLASS_PATTERNS[1].exec(code)
  if (typeMatch) {
    return { kind: 'class', name: typeMatch[1] }
  }
  const classMatch = CLASS_PATTERNS[0].exec(code)
  if (classMatch) {
    return { kind: 'class', name: classMatch[2] ?? classMatch[1] }
  }
  const funcMatch = matchFirst(FUNCTION_PATTERNS, code)
  if (funcMatch) {
    return { kind: 'function', name: funcMatch[1] }
  }
  if (code.includes('{')) {
    const methodMatch = METHOD_PATTERN.exec(code)
    if (methodMatch && !CONTROL_KEYWORDS.has(methodMatch[1])) {
      return { kind: insideClass ? 'method' : 'function', name: methodMatch[1] }
    }
  }
  const fieldMatch = matchFirst(FIELD_PATTERNS, code)
  if (fieldMatch && !CONTROL_KEYWORDS.has(fieldMatch[1])) {
    return { kind: 'field', name: fieldMatch[1] }
  }
  return null
}

function collectBraceSymbols(filePath, lines, cleaned, ext) {
  const { before, after } = braceDepths(cleaned)
  const symbols = []
  for (let index = 0; index < lines.length; index++) {
    const code = cleaned[index]
    if (!code.trim()) continue
    const insideClass = before[index] > 0
    const decl = declarationOf(code, ext, insideClass)
    if (!decl) continue
    const end = findBraceEnd(index, cleaned, before, after)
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

function collectIndentSymbols(lines, cleaned, ext) {
  const symbols = []
  const pattern = ext === '.py'
    ? /^\s*(?:(?:async)\s+)?def\s+([A-Za-z_$][\w$]*)\s*\(|^\s*class\s+([A-Za-z_$][\w$]*)/
    : /^\s*([A-Za-z_$][\w$-]*)\s*[:=]/
  for (let index = 0; index < lines.length; index++) {
    const code = cleaned[index]
    if (!code.trim()) continue
    const match = pattern.exec(code)
    if (!match) continue
    const isDef = ext === '.py' && Boolean(match[1])
    const isClass = ext === '.py' && Boolean(match[2])
    const kind = isClass ? 'class' : isDef ? 'function' : 'field'
    const name = isClass ? match[2] : isDef ? match[1] : match[1]
    const end = findIndentEnd(index, lines, cleaned, indentWidth(lines[index]))
    symbols.push({
      kind,
      name,
      start: index + 1,
      end: end + 1,
      detail: lines[index].trim().slice(0, 160)
    })
  }
  return symbols
}

function collectHtmlSymbols(lines, cleaned) {
  const symbols = []
  const tagPattern = /<([A-Za-z][\w-]*)\b([^>]*)>/g
  for (let index = 0; index < lines.length; index++) {
    let match
    tagPattern.lastIndex = 0
    while ((match = tagPattern.exec(cleaned[index])) !== null) {
      const attrs = match[2] ?? ''
      const id = /\bid\s*=\s*['"]?([A-Za-z_$][\w$-]*)/.exec(attrs)?.[1]
      const cls = /\bclass\s*=\s*['"]?([A-Za-z_$][\w$-]*)/.exec(attrs)?.[1]
      const name = id || cls || match[1]
      symbols.push({
        kind: 'field',
        name,
        start: index + 1,
        end: index + 1,
        detail: lines[index].trim().slice(0, 160)
      })
    }
  }
  return symbols
}

function collectCssSymbols(lines, cleaned) {
  const symbols = []
  const selector = /^\s*([.#]?[A-Za-z_$][\w$-]*(?:[^{}]*))\s*\{/
  for (let index = 0; index < lines.length; index++) {
    const match = selector.exec(cleaned[index])
    if (!match) continue
    const name = match[1].trim().split(/[\s,:>+~]/)[0].replace(/^[.#]/, '')
    if (!name) continue
    const end = findBraceEnd(index, cleaned, new Array(lines.length).fill(0), (() => {
      const { after } = braceDepths(cleaned)
      return after
    })())
    symbols.push({
      kind: 'field',
      name,
      start: index + 1,
      end: end + 1,
      detail: lines[index].trim().slice(0, 160)
    })
  }
  return symbols
}

function collectJsonSymbols(lines, cleaned) {
  const symbols = []
  for (let index = 0; index < lines.length; index++) {
    const match = DECLARATIVE_PATTERNS[4].exec(cleaned[index])
    if (!match) continue
    symbols.push({
      kind: 'field',
      name: match[1],
      start: index + 1,
      end: index + 1,
      detail: lines[index].trim().slice(0, 160)
    })
  }
  return symbols
}

function dedupe(symbols) {
  const seen = new Set()
  return symbols.filter((item) => {
    const key = `${item.kind}|${item.name}|${item.start}|${item.end}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** 与 loadTreeSitter 同签名，供 prepareOutlineContext 作为无二进制替代引擎。 */
export function loadJsOutlineParser(extensions = []) {
  const names = new Set(
    extensions.map((ext) => String(ext).toLowerCase()).filter((ext) => SUPPORTED_EXTENSIONS.has(ext))
  )
  return {
    source: 'js-outline',
    supports(filePath) {
      const ext = extname(String(filePath)).toLowerCase()
      return names.size === 0 ? SUPPORTED_EXTENSIONS.has(ext) : names.has(ext)
    },
    parse(filePath, content) {
      const ext = extname(String(filePath)).toLowerCase()
      if (!SUPPORTED_EXTENSIONS.has(ext)) return null
      const lines = splitLines(content)
      const cleaned = cleanLines(lines, ext)
      let symbols
      if (HTML_EXTENSIONS.has(ext)) {
        symbols = collectHtmlSymbols(lines, cleaned)
      } else if (CSS_EXTENSIONS.has(ext)) {
        symbols = collectCssSymbols(lines, cleaned)
      } else if (ext === '.json') {
        symbols = collectJsonSymbols(lines, cleaned)
      } else if (INDENT_EXTENSIONS.has(ext)) {
        symbols = collectIndentSymbols(lines, cleaned, ext)
      } else {
        symbols = collectBraceSymbols(filePath, lines, cleaned, ext)
      }
      return dedupe(symbols)
    }
  }
}
