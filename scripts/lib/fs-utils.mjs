import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { realpathSync } from 'node:fs'
import { debug } from './debug.mjs'

export const STATE_DIR_NAME = '.deep9999-skill'

export function stateDir(root) {
  return join(root, STATE_DIR_NAME)
}

export function toPosix(value) {
  return value.split(sep).join('/')
}

export function isUnder(path, parent) {
  const rel = relative(parent, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export function resolveWorkspace(rootArg) {
  const root = resolve(rootArg || process.env.DEEP9999_SKILL_ROOT || process.cwd())
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`工作区不存在或不是目录：${root}`)
  }
  return realpathSync(root)
}

export function resolveInsideRoot(root, inputPath, options = {}) {
  if (typeof inputPath !== 'string' || !inputPath.trim()) {
    throw new Error('缺少 --path 参数')
  }
  const raw = isAbsolute(inputPath) ? inputPath : resolve(root, inputPath)
  const mustExist = options.mustExist !== false
  let real
  if (existsSync(raw)) {
    real = realpathSync(raw)
  } else if (!mustExist) {
    const parent = dirname(raw)
    if (!existsSync(parent)) {
      throw new Error(`目标父目录不存在：${inputPath}`)
    }
    real = join(realpathSync(parent), raw.slice(parent.length + 1))
  } else {
    throw new Error(`文件不存在：${inputPath}`)
  }
  const rel = toPosix(relative(root, real))
  return { abs: real, rel }
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
}

export function readTextFile(path) {
  return readFileSync(path, 'utf8')
}

export function readJsonFile(path, fallback) {
  try {
    if (!existsSync(path)) {
      return fallback
    }
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return fallback
  }
}

export function writeJsonFile(path, value) {
  ensureDir(dirname(path))
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

export function hashText(text) {
  return createHash('sha256').update(text).digest('hex')
}

export function fileHash(raw) {
  return createHash('sha256').update(raw).digest('hex')
}

export function detectEol(text) {
  return text.includes('\r\n') ? '\r\n' : '\n'
}

export function normalizeNewlines(text, eol) {
  return text.replace(/\r\n|\r|\n/g, eol)
}

export function splitLines(text) {
  if (!text) {
    return []
  }
  const lines = text.split(/\r?\n/)
  if (lines[lines.length - 1] === '' && /(?:\r?\n)$/.test(text)) {
    lines.pop()
  }
  return lines
}

export function countLines(text, eol) {
  if (!text) {
    return 0
  }
  const parts = text.split(eol)
  return parts[parts.length - 1] === '' ? parts.length - 1 : parts.length
}

export function atomicWriteFile(absPath, content) {
  const dir = dirname(absPath)
  const temp = join(dir, `.${randomBytes(6).toString('hex')}.deep9999-tmp`)
  let mode
  try {
    mode = statSync(absPath).mode
  } catch {
    mode = undefined
  }
  try {
    writeFileSync(temp, content, 'utf8')
    if (mode !== undefined) {
      chmodSync(temp, mode)
    }
    renameSync(temp, absPath)
  } catch (error) {
    try {
      rmSync(temp, { force: true })
    } catch {
      // 忽略清理失败
    }
    throw error
  }
}

export function pathKey(root, absPath) {
  return toPosix(relative(root, absPath))
}

export function isProbablyBinary(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192))
  for (let index = 0; index < sample.length; index++) {
    if (sample[index] === 0) {
      return true
    }
  }
  return false
}

export function debugWalk(scope, message, data) {
  debug(scope, message, data)
}
