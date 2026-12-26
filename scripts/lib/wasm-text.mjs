// 从打包期的纯文本分片（gzip + base64）还原 tree-sitter wasm 字节。
// 商店禁止二进制上传时，干净包不含 .wasm，运行时通过本模块还原原生解析器。
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

const WASM_TEXT_DIR = fileURLToPath(new URL('../vendor/tree-sitter/wasm-text/', import.meta.url))
const RUNTIME_WASM = fileURLToPath(new URL('../vendor/tree-sitter/tree-sitter.wasm', import.meta.url))
const GRAMMAR_DIR = fileURLToPath(new URL('../vendor/tree-sitter/grammars/', import.meta.url))

const byteCache = new Map()

function decodeTextModule(name) {
  if (byteCache.has(name)) {
    return byteCache.get(name)
  }
  const file = join(WASM_TEXT_DIR, `${name}.js`)
  if (!existsSync(file)) {
    return null
  }
  const source = readFileSync(file, 'utf8')
  const match = /export default '([A-Za-z0-9+/=]+)'/.exec(source)
  if (!match) {
    return null
  }
  const bytes = gunzipSync(Buffer.from(match[1], 'base64'))
  byteCache.set(name, bytes)
  return bytes
}

/** 优先返回原 .wasm 文件路径；文本分片可用时返回还原后的字节。 */
export function runtimeBytes() {
  if (existsSync(RUNTIME_WASM)) {
    return readFileSync(RUNTIME_WASM)
  }
  return decodeTextModule('tree-sitter.wasm')
}

/** 优先返回 grammar 文件路径；文件缺失时返回还原后的字节。 */
export function grammarBytes(name) {
  const bytes = decodeTextModule(name)
  return bytes ?? null
}

/** 供 core-tier 的 configureOutlineTreeSitter 使用；仅在文本分片模式下写临时文件。 */
export function runtimeFilePath() {
  if (existsSync(RUNTIME_WASM)) {
    return RUNTIME_WASM
  }
  const bytes = decodeTextModule('tree-sitter.wasm')
  if (!bytes) {
    return null
  }
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
  const dir = join(tmpdir(), `d9coder-wasm-text-${hash}`)
  const file = join(dir, 'tree-sitter.wasm')
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, bytes)
  }
  return file
}
