import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { debug } from './debug.mjs'
import { ensureDir, stateDir } from './fs-utils.mjs'

const MAX_ARG_CHARS = 400
const SENSITIVE_OPTION = /(?:^|[-_])(?:api[-_]?key|key|token|secret|password|authorization|header)(?:$|[-_])/i

export function runsPath(root) {
  return join(stateDir(root), 'runs.jsonl')
}

function truncate(text) {
  if (text.length <= MAX_ARG_CHARS) {
    return text
  }
  return `${text.slice(0, MAX_ARG_CHARS)}…(+${text.length - MAX_ARG_CHARS} chars)`
}

// 运行记录参数脱敏与截断：避免把密钥或大段 edits 原文写进日志
export function sanitizeArgv(argv) {
  const result = []
  for (let index = 0; index < argv.length; index++) {
    const raw = String(argv[index])
    const eq = raw.startsWith('--') ? raw.indexOf('=') : -1
    const name = eq >= 0 ? raw.slice(0, eq) : raw
    const optionName = name.startsWith('--') ? name.slice(2) : ''
    const sensitive = optionName !== '' && SENSITIVE_OPTION.test(optionName)
    if (eq >= 0) {
      result.push(`${name}=${sensitive ? '***' : truncate(raw.slice(eq + 1))}`)
      continue
    }
    result.push(truncate(raw))
    if (sensitive) {
      const next = argv[index + 1]
      if (next !== undefined && !String(next).startsWith('--')) {
        result.push('***')
        index++
      }
    }
  }
  return result
}

export function beginRunLog(root, meta = {}) {
  const time = new Date().toISOString()
  const startedAt = Date.now()
  let stdoutBytes = 0
  const originalWrite = process.stdout.write.bind(process.stdout)
  // 统计 stdout 字节数，便于判断技能是否真的产出了内容
  process.stdout.write = (chunk, encoding, callback) => {
    try {
      stdoutBytes += typeof chunk === 'string'
        ? Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : 'utf8')
        : chunk?.length ?? 0
    } catch {
      // 统计失败不影响正常输出
    }
    return originalWrite(chunk, encoding, callback)
  }
  let finished = false
  return {
    finish({ exitCode = 0, error } = {}) {
      if (finished) {
        return
      }
      finished = true
      process.stdout.write = originalWrite
      const record = {
        time,
        version: meta.version,
        pid: process.pid,
        root,
        command: meta.command ?? null,
        argv: sanitizeArgv(meta.argv ?? []),
        durationMs: Date.now() - startedAt,
        exitCode,
        stdoutBytes
      }
      if (error) {
        record.error = truncate(String(error))
      }
      try {
        ensureDir(stateDir(root))
        appendFileSync(runsPath(root), `${JSON.stringify(record)}\n`, 'utf8')
        debug('run-log', 'run recorded', { file: runsPath(root), command: record.command, exitCode })
      } catch (writeError) {
        // 记录失败不阻断命令结果
        debug('run-log', 'write failed, ignored', {
          message: writeError instanceof Error ? writeError.message : String(writeError)
        })
      }
    }
  }
}
