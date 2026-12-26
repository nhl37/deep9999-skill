import { existsSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { loadJsOutlineParser } from './js-outline-parser.mjs'
import { grammarBytes, runtimeBytes } from './wasm-text.mjs'

const RUNTIME_JS = fileURLToPath(new URL('../vendor/tree-sitter/tree-sitter.js', import.meta.url))
const RUNTIME_WASM = fileURLToPath(new URL('../vendor/tree-sitter/tree-sitter.wasm', import.meta.url))
const GRAMMAR_DIR = fileURLToPath(new URL('../vendor/tree-sitter/grammars/', import.meta.url))

// tree-sitter-wasms 0.1.13 的 yaml / elm / ql wasm 与内置 runtime 不兼容，交给轻量解析。
const GRAMMARS = {
  '.ts': 'tree-sitter-typescript.wasm',
  '.mts': 'tree-sitter-typescript.wasm',
  '.cts': 'tree-sitter-typescript.wasm',
  '.js': 'tree-sitter-javascript.wasm',
  '.jsx': 'tree-sitter-javascript.wasm',
  '.mjs': 'tree-sitter-javascript.wasm',
  '.cjs': 'tree-sitter-javascript.wasm',
  '.py': 'tree-sitter-python.wasm',
  '.java': 'tree-sitter-java.wasm',
  '.c': 'tree-sitter-c.wasm',
  '.h': 'tree-sitter-c.wasm',
  '.cc': 'tree-sitter-cpp.wasm',
  '.cpp': 'tree-sitter-cpp.wasm',
  '.cxx': 'tree-sitter-cpp.wasm',
  '.hpp': 'tree-sitter-cpp.wasm',
  '.hxx': 'tree-sitter-cpp.wasm',
  '.cs': 'tree-sitter-c_sharp.wasm',
  '.go': 'tree-sitter-go.wasm',
  '.rs': 'tree-sitter-rust.wasm',
  '.kt': 'tree-sitter-kotlin.wasm',
  '.kts': 'tree-sitter-kotlin.wasm',
  '.php': 'tree-sitter-php.wasm',
  '.rb': 'tree-sitter-ruby.wasm',
  '.swift': 'tree-sitter-swift.wasm',
  '.m': 'tree-sitter-objc.wasm',
  '.mm': 'tree-sitter-objc.wasm',
  '.html': 'tree-sitter-html.wasm',
  '.htm': 'tree-sitter-html.wasm',
  '.css': 'tree-sitter-css.wasm',
  '.json': 'tree-sitter-json.wasm',
  '.dart': 'tree-sitter-dart.wasm',
  '.toml': 'tree-sitter-toml.wasm',
  '.erb': 'tree-sitter-embedded_template.wasm',
  '.ejs': 'tree-sitter-embedded_template.wasm',
  '.systemrdl': 'tree-sitter-systemrdl.wasm'
}

const CLASS_TYPES = new Set([
  'class', 'class_declaration', 'class_definition', 'class_specifier', 'class_item',
  'interface_declaration', 'interface_definition',
  'enum_declaration', 'enum_specifier', 'enum_item',
  'struct_declaration', 'struct_specifier', 'struct_item',
  'record_declaration', 'trait_declaration', 'trait_item',
  'module_declaration', 'module_item', 'singleton_class',
  'namespace_declaration', 'namespace_definition',
  'object_declaration', 'object_item',
  'type_alias_declaration', 'type_declaration', 'type_spec',
  'protocol_declaration', 'actor_declaration',
  'extension_declaration', 'extension',
  'component_declaration', 'element', 'tag'
])

const FUNCTION_TYPES = new Set([
  'function', 'function_declaration', 'function_definition', 'function_item',
  'function_expression', 'arrow_function', 'generator_function_declaration',
  'function_signature', 'lambda', 'lambda_expression', 'proc_declaration',
  'sub_declaration', 'func_declaration', 'macro_definition', 'test_declaration',
  'def', 'function_clause'
])

const METHOD_TYPES = new Set([
  'method', 'method_declaration', 'method_definition', 'method_item',
  'method_signature', 'abstract_method_signature', 'constructor_declaration',
  'constructor_definition', 'destructor_definition', 'singleton_method',
  'init_declaration', 'deinit_declaration'
])

const FIELD_TYPES = new Set([
  'declaration', 'constant_declaration', 'variable_declaration',
  'variable_declarator', 'const_declaration', 'let_declaration', 'var_declaration',
  'field_declaration', 'field_definition', 'field_item',
  'property_declaration', 'property_definition', 'property_signature',
  'global_variable_declaration', 'static_declaration', 'enumerator',
  'attribute_declaration', 'attribute_item'
])

const NAME_TYPES = new Set([
  'identifier', 'simple_identifier', 'type_identifier', 'property_identifier', 'field_identifier',
  'shorthand_property_identifier', 'variable_name', 'function_name',
  'method_name', 'attribute_name', 'tag_name', 'constant', 'name', 'key', 'string'
])

let runtimePromise = null
const languages = new Map()
const parsers = new Map()

function normalizeExtension(value) {
  const ext = extname(String(value ?? '')).toLowerCase()
  return ext || (String(value ?? '').startsWith('.') ? String(value).toLowerCase() : '')
}

function cleanName(text) {
  const raw = String(text ?? '').trim()
  if (!raw) {
    return ''
  }
  return raw
    .replace(/^["'`]/, '')
    .replace(/["'`]$/, '')
    .replace(/^[*&]\s*/, '')
    .split(/\s+/)[0]
}

function symbolName(node) {
  if (node.type === 'init_declaration') {
    return 'init'
  }
  if (node.type === 'deinit_declaration') {
    return 'deinit'
  }
  for (const field of ['name', 'property', 'key']) {
    const target = node.childForFieldName?.(field)
    if (target) {
      const name = cleanName(target.text)
      if (name && NAME_TYPES.has(target.type)) {
        return name
      }
    }
  }
  for (const child of node.namedChildren ?? []) {
    if (NAME_TYPES.has(child.type)) {
      const name = cleanName(child.text)
      if (name) {
        return name
      }
    }
    for (const grand of child.namedChildren ?? []) {
      if (NAME_TYPES.has(grand.type)) {
        const name = cleanName(grand.text)
        if (name) {
          return name
        }
      }
    }
  }
  return ''
}

function symbolKind(node) {
  if (node.type === 'variable_declarator') {
    const value = node.childForFieldName?.('value')
    if (value && (value.type === 'arrow_function' || value.type === 'function_expression' || value.type === 'function')) {
      return 'function'
    }
  }
  if (CLASS_TYPES.has(node.type)) {
    return 'class'
  }
  if (METHOD_TYPES.has(node.type)) {
    return 'method'
  }
  if (FUNCTION_TYPES.has(node.type)) {
    return 'function'
  }
  if (FIELD_TYPES.has(node.type)) {
    return 'field'
  }
  return null
}

function detailOf(node) {
  const text = String(node.text ?? '').split(/\r?\n/)[0].trim()
  return text.length > 160 ? `${text.slice(0, 160)}…` : text
}

function collectSymbols(root) {
  const symbols = []
  const seen = new Set()
  // 骨架先只保留最小单位（类/函数/方法/顶层定义）；单位超过 150 行才下探其内部局部变量。
  const DRILL_MIN_LINES = 150
  const LOCAL_VARIABLE_TYPES = new Set([
    'variable_declarator', 'variable_declaration', 'const_declaration', 'let_declaration', 'var_declaration'
  ])
  // 匿名函数/箭头函数不是独立最小单位：名字从参数里取出来只会造成重复骨架。
  const EXPRESSION_FUNCTION_TYPES = new Set([
    'arrow_function', 'function_expression', 'lambda', 'lambda_expression'
  ])
  const visit = (node, owner, drill) => {
    if (!node) {
      return
    }
    const kind = symbolKind(node)
    const name = kind ? symbolName(node) : ''
    const start = node.startPosition.row + 1
    const end = Math.max(start, node.endPosition.row + 1)
    const expressionFunction = EXPRESSION_FUNCTION_TYPES.has(node.type)
    const isUnit = !expressionFunction && (kind === 'class' || kind === 'function' || kind === 'method')
    const localVariable = Boolean(owner) && LOCAL_VARIABLE_TYPES.has(node.type)
    if (kind && name && !expressionFunction && (!localVariable || drill)) {
      const key = `${kind}|${name}|${start}|${end}`
      if (!seen.has(key)) {
        seen.add(key)
        symbols.push({ kind, name, start, end, detail: detailOf(node) })
      }
    }
    const nextOwner = isUnit && name ? { name, start, end } : owner
    const nextDrill = isUnit && name ? end - start + 1 > DRILL_MIN_LINES : drill
    for (const child of node.namedChildren ?? []) {
      visit(child, nextOwner, nextDrill)
    }
  }
  visit(root, null, false)
  return symbols
}

async function ensureRuntime() {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      if (!existsSync(RUNTIME_JS)) {
        throw new Error('内置 Tree-sitter runtime 缺失')
      }
      const mod = await import(pathToFileURL(RUNTIME_JS).href)
      const Parser = mod.Parser ?? mod.default?.Parser ?? mod.default
      const Language = mod.Language ?? mod.default?.Language
      if (!Parser || !Language) {
        throw new Error('内置 Tree-sitter runtime 无法加载 Parser/Language')
      }
      const wasm = existsSync(RUNTIME_WASM) ? null : runtimeBytes()
      if (!existsSync(RUNTIME_WASM) && !wasm) {
        throw new Error('内置 Tree-sitter runtime 缺失')
      }
      await Parser.init(wasm ? { wasmBinary: wasm } : { locateFile: () => RUNTIME_WASM })
      return { Parser, Language }
    })().catch((error) => {
      runtimePromise = null
      throw error
    })
  }
  return runtimePromise
}

export async function loadTreeSitter(extensions = []) {
  const { Parser, Language } = await ensureRuntime()
  const names = new Set()
  for (const ext of extensions) {
    const grammar = GRAMMARS[normalizeExtension(ext)]
    if (grammar) {
      names.add(grammar)
    }
  }
  if (extensions.length === 0 && names.size === 0) {
    for (const grammar of Object.values(GRAMMARS)) {
      names.add(grammar)
    }
  }
  for (const name of names) {
    if (languages.has(name)) {
      continue
    }
    const file = join(GRAMMAR_DIR, name)
    if (existsSync(file)) {
      languages.set(name, await Language.load(file))
      continue
    }
    const bytes = grammarBytes(name)
    if (!bytes) {
      // 精简安装/发布包未内置该语言语法时跳过，buildOutline 自动回退轻量解析。
      continue
    }
    languages.set(name, await Language.load(bytes))
  }

  return {
    source: 'tree-sitter',
    supports(filePath) {
      return Boolean(GRAMMARS[normalizeExtension(filePath)])
    },
    parse(filePath, content) {
      const grammar = GRAMMARS[normalizeExtension(filePath)]
      if (!grammar || !languages.has(grammar)) {
        return null
      }
      let parser = parsers.get(grammar)
      if (!parser) {
        parser = new Parser()
        parser.setLanguage(languages.get(grammar))
        parsers.set(grammar, parser)
      }
      const tree = parser.parse(content)
      return collectSymbols(tree.rootNode)
    }
  }
}

export async function prepareOutlineContext(root, options = {}) {
  const extensions = Array.isArray(options.extensions)
    ? options.extensions
    : options.extensions instanceof Set
      ? [...options.extensions]
      : []
  try {
    const treeSitter = await loadTreeSitter(extensions)
    return {
      treeSitter,
      source: 'tree-sitter',
      ts: null,
      compilerPath: null,
      notice: null,
      fallback: false
    }
  } catch (error) {
    const treeSitter = loadJsOutlineParser(extensions)
    return {
      treeSitter,
      source: 'js-outline',
      ts: null,
      compilerPath: null,
      notice: error instanceof Error ? error.message : String(error),
      fallback: true
    }
  }
}
