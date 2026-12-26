import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import zlib from 'node:zlib'

const SESSION_ROOTS = [
  { name: 'codebuddy', dir: join(homedir(), '.codebuddy', 'projects') },
  { name: 'workbuddy', dir: join(homedir(), '.workbuddy', 'projects') },
  { name: 'dsh', dir: join(homedir(), '.dsh', 'sessions'), layout: 'dsh' }
]

const NATIVE_EDIT_TOOLS = new Set(['edit', 'multiedit', 'write', 'notebookedit'])
const NATIVE_READ_TOOLS = new Set(['read', 'grep', 'glob'])
const SKILL_CLI_RE = /cli\.mjs["']?\s+([A-Za-z][\w-]*)/g

function decompressZstd(file) {
  if (typeof zlib.zstdDecompressSync === 'function') {
    try {
      return zlib.zstdDecompressSync(readFileSync(file)).toString('utf8')
    } catch {
      // 多帧追加的日志可能不被单帧 API 支持，回退系统 zstd
    }
  }
  return execFileSync('zstd', ['-dc', file], { maxBuffer: 256 * 1024 * 1024 }).toString('utf8')
}

function readSessionText(file) {
  if (/\.zstd$/i.test(file)) {
    return decompressZstd(file)
  }
  return readFileSync(file, 'utf8')
}

function readJsonl(file) {
  const records = []
  let raw
  try {
    raw = readSessionText(file)
  } catch {
    return records
  }
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) {
      continue
    }
    try {
      records.push(JSON.parse(line))
    } catch {
      // 忽略损坏行，避免单行问题毁掉整次诊断
    }
  }
  return records
}

function syntheticKind(text) {
  if (!text) {
    return 'context'
  }
  if (/^<conversation_history_summary>/.test(text)) {
    return 'compaction-summary'
  }
  if (/^请根据上方的上下文摘要继续对话/.test(text)) {
    return 'compaction-continue'
  }
  if (/^<task-notification>/.test(text)) {
    return 'task-notification'
  }
  if (/^<(?:command-name|local-command-stdout|user-prompt-submit-hook)>/.test(text)) {
    return 'command'
  }
  return null
}

function extractUser(record) {
  const parts = Array.isArray(record.content) ? record.content : [record.content]
  let raw = ''
  let imageCount = 0
  for (const part of parts) {
    if (typeof part === 'string') {
      raw += part
      continue
    }
    if (!part || typeof part !== 'object') {
      continue
    }
    const type = part.type || ''
    if (type === 'input_text' || type === 'text' || type === 'output_text') {
      raw += part.text ?? part.content ?? ''
    } else if (
      type === 'input_image' ||
      type === 'image_blob_ref' ||
      type === 'image_url' ||
      type === 'image'
    ) {
      imageCount++
    }
  }
  const imagePaths = []
  const withoutPaths = raw.replace(/<image_local_path>([\s\S]*?)<\/image_local_path>/g, (_, p) => {
    if (p.trim()) {
      imagePaths.push(p.trim())
    }
    return ''
  })
  const withoutReminders = withoutPaths.replace(
    /<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/g,
    ''
  )
  const stripped = withoutReminders.trim()
  const kind = syntheticKind(stripped)
  if (kind) {
    const summaryMatch = /<summary>([\s\S]*?)<\/summary>/.exec(stripped)
    return {
      synthetic: true,
      kind,
      preview: (summaryMatch ? summaryMatch[1] : stripped).replace(/\s+/g, ' ').trim().slice(0, 240)
    }
  }
  return {
    synthetic: false,
    text: stripped,
    rawText: raw.trim(),
    imageCount,
    imagePaths
  }
}

function recordTimestamp(record) {
  return typeof record.timestamp === 'number' ? record.timestamp : 0
}

function maxTimestamp(events, fallback) {
  let max = fallback
  for (const event of events) {
    const ts = recordTimestamp(event)
    if (ts > max) {
      max = ts
    }
  }
  return max
}

function isDshSession(file, records) {
  if (records.some((record) => record && record.type === 'session' && record.version >= 4)) {
    return true
  }
  return /[\\/]\.dsh[\\/]sessions[\\/]/.test(file) || /\.jsonl\.zstd$/i.test(file)
}

function dshInjectedPreview(data, content) {
  const sections = Array.isArray(data?.source?.sections) ? data.source.sections : []
  if (sections.length > 0) {
    return sections.map((item) => item.name).filter(Boolean).join('、')
  }
  const entries = Array.isArray(data?.source?.entries) ? data.source.entries : []
  if (entries.length > 0) {
    return `技能目录 ${entries.length} 个：${entries.map((item) => item.name).join(', ')}`
  }
  const text = content
    .map((part) => (typeof part === 'string' ? part : part?.text ?? ''))
    .join('')
    .replace(/<\/?system-reminder>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.slice(0, 240)
}

function parseDshSession(file, records) {
  const header = records.find((record) => record && record.type === 'session') || {}
  const rawId = typeof header.id === 'string' && header.id ? header.id : basename(dirname(file))
  const session = {
    file,
    id: rawId.replace(/^session-/, ''),
    cwd: typeof header.cwd === 'string' ? header.cwd : null,
    title: null,
    models: [],
    turns: []
  }
  const modelSet = new Set()
  const stepInfo = new Map()
  let current = null
  for (const record of records) {
    if (!record || typeof record !== 'object') {
      continue
    }
    const time = typeof record.time === 'number' ? record.time : 0
    const data = record.data && typeof record.data === 'object' ? record.data : {}
    if (!session.cwd && typeof record.cwd === 'string') {
      session.cwd = record.cwd
    }
    if (record.type === 'session/title' && typeof data.title === 'string' && data.title) {
      if (!session.title || (data.source && data.source.kind && data.source.kind !== 'fallback')) {
        session.title = data.title
      }
      continue
    }
    if (record.type === 'request/context' && typeof data.model === 'string' && data.model) {
      modelSet.add(data.model)
    }
    if (record.type === 'request/header') {
      const model = data.header?.config?.model
      if (typeof model === 'string' && model) {
        modelSet.add(model)
      }
    }
    if (record.type === 'user/message') {
      const source = data.source && typeof data.source === 'object' ? data.source : {}
      const content = Array.isArray(data.content) ? data.content : data.content != null ? [data.content] : []
      if (source.kind === 'user') {
        const user = extractUser({ content })
        if (user.synthetic) {
          if (current) {
            current.injected.push({ ts: time, kind: user.kind, preview: user.preview })
          }
          continue
        }
        current = {
          index: session.turns.length + 1,
          startTs: time,
          user,
          events: [],
          injected: []
        }
        session.turns.push(current)
      } else if (current) {
        current.injected.push({
          ts: time,
          kind: source.kind || 'injected',
          preview: dshInjectedPreview(data, content)
        })
      }
      continue
    }
    if (!current) {
      continue
    }
    const turnNo = data.turn ?? null
    const stepNo = data.step ?? null
    if (record.type === 'assistant/message') {
      const message = data.message && typeof data.message === 'object' ? data.message : {}
      const usage = data.usage && typeof data.usage === 'object' ? data.usage : null
      const stepKey = `${turnNo}:${stepNo}`
      const messageId = message.id || `dsh-${stepKey}`
      if (turnNo != null && stepNo != null) {
        stepInfo.set(stepKey, { messageId, usage })
      }
      const model = message.source?.model
      if (typeof model === 'string' && model) {
        modelSet.add(model)
      }
      const providerData = { stepSeq: stepNo, messageId, rawUsage: usage }
      for (const part of Array.isArray(message.content) ? message.content : []) {
        if (!part || typeof part !== 'object') {
          continue
        }
        if (part.type === 'reasoning' && typeof part.text === 'string' && part.text) {
          current.events.push({
            type: 'reasoning',
            timestamp: time,
            content: [{ type: 'text', text: part.text }],
            providerData
          })
        } else if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
          current.events.push({
            type: 'message',
            role: 'assistant',
            timestamp: time,
            content: [{ type: 'output_text', text: part.text }],
            providerData
          })
        }
      }
      continue
    }
    if (record.type === 'tool/call') {
      const info = stepInfo.get(`${turnNo}:${stepNo}`) || {}
      current.events.push({
        type: 'function_call',
        timestamp: time,
        callId: data.callId ?? null,
        name: data.name || 'unknown',
        arguments: data.arguments,
        providerData: {
          stepSeq: stepNo,
          messageId: info.messageId || `dsh-${turnNo}:${stepNo}`,
          rawUsage: info.usage || null
        }
      })
      continue
    }
    if (record.type === 'tool/result') {
      const message = data.message && typeof data.message === 'object' ? data.message : {}
      const text = (Array.isArray(message.content) ? message.content : [])
        .map((part) => (typeof part === 'string' ? part : part?.text ?? ''))
        .join('')
      const rawError = data.error
      const errorText = rawError
        ? typeof rawError === 'string'
          ? rawError
          : rawError.message || rawError.name || JSON.stringify(rawError)
        : ''
      current.events.push({
        type: 'function_call_result',
        timestamp: time,
        callId: message.toolCallId || data.callId || null,
        status: message.isError || rawError ? 'error' : 'completed',
        output: { text: text || errorText },
        error: errorText || undefined,
        providerData: {
          stepSeq: stepNo,
          messageId: stepInfo.get(`${turnNo}:${stepNo}`)?.messageId || `dsh-${turnNo}:${stepNo}`
        }
      })
      continue
    }
  }
  session.models = [...modelSet]
  session.recordCount = records.length
  return session
}

export function parseSession(file) {
  const records = readJsonl(file)
  if (isDshSession(file, records)) {
    return parseDshSession(file, records)
  }
  const session = {
    file,
    id: basename(file, '.jsonl'),
    cwd: null,
    title: null,
    models: [],
    turns: []
  }
  let current = null
  const modelSet = new Set()
  for (const record of records) {
    if (!session.cwd && typeof record.cwd === 'string') {
      session.cwd = record.cwd
    }
    if (record.type === 'ai-title' && record.aiTitle) {
      session.title = record.aiTitle
    }
    if (record.type === 'message' && record.role === 'user') {
      const user = extractUser(record)
      if (!user.synthetic) {
        current = {
          index: session.turns.length + 1,
          startTs: recordTimestamp(record),
          user,
          events: [],
          injected: []
        }
        session.turns.push(current)
      } else if (current) {
        current.injected.push({
          ts: recordTimestamp(record),
          kind: user.kind,
          preview: user.preview
        })
      }
      continue
    }
    if (!current) {
      continue
    }
    if (record.type === 'reasoning' || record.type === 'function_call' || record.type === 'function_call_result' || record.type === 'context-usage' || record.type === 'acp-terminal-state') {
      current.events.push(record)
    } else if (record.type === 'message' && record.role === 'assistant') {
      current.events.push(record)
    }
    const pd = record.providerData
    if (pd && typeof pd.model === 'string' && pd.model) {
      modelSet.add(pd.model)
    }
  }
  session.models = [...modelSet]
  session.recordCount = records.length
  return session
}

export function peekSession(file) {
  const records = readJsonl(file)
  if (isDshSession(file, records)) {
    const parsed = parseDshSession(file, records)
    return {
      title: parsed.title,
      cwd: parsed.cwd,
      model: parsed.models[0] || null,
      qaCount: parsed.turns.length
    }
  }
  const result = { title: null, cwd: null, model: null, qaCount: 0 }
  for (const record of records) {
    if (!result.cwd && typeof record.cwd === 'string') {
      result.cwd = record.cwd
    }
    if (record.type === 'ai-title' && record.aiTitle) {
      result.title = record.aiTitle
    }
    if (!result.model && typeof record.providerData?.model === 'string') {
      result.model = record.providerData.model
    }
    if (record.type === 'message' && record.role === 'user') {
      const user = extractUser(record)
      if (!user.synthetic) {
        result.qaCount++
      }
    }
  }
  return result
}

export function encodeProjectDir(cwd) {
  return resolve(cwd)
    .replace(/^[/\\]+/, '')
    .replace(/[:\\/]+/g, '-')
}

export function dshProjectKey(cwd) {
  const raw = resolve(cwd)
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  const slug = readable.replace(/^-+/, '') || 'root'
  return `--${slug.slice(0, 251)}--`
}

function rootsFor(source) {
  if (!source || source === 'auto') {
    return SESSION_ROOTS
  }
  const found = SESSION_ROOTS.filter((root) => root.name === source)
  if (found.length === 0) {
    throw new Error(`未知会话来源：${source}（可选 auto、codebuddy、workbuddy、dsh）`)
  }
  return found
}

function listJsonl(dir) {
  if (!existsSync(dir)) {
    return []
  }
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => {
      const file = join(dir, name)
      try {
        const stat = statSync(file)
        return {
          id: basename(name, '.jsonl'),
          file,
          mtimeMs: stat.mtimeMs,
          size: stat.size
        }
      } catch {
        return null
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
}

function pickDshLogFile(sessionDir) {
  let names
  try {
    names = readdirSync(sessionDir)
  } catch {
    return null
  }
  const logs = []
  for (const name of names) {
    const match = /^session\.v(\d+)\.jsonl(?:\.zstd)?$/i.exec(name)
    if (match) {
      logs.push({ version: Number(match[1]), file: join(sessionDir, name) })
    }
  }
  if (logs.length === 0) {
    return null
  }
  logs.sort((a, b) => b.version - a.version)
  return logs[0].file
}

function listDshProjectSessions(projectDir) {
  let entries
  try {
    entries = readdirSync(projectDir, { withFileTypes: true })
  } catch {
    return []
  }
  const items = []
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue
    }
    const file = pickDshLogFile(join(projectDir, entry.name))
    if (!file) {
      continue
    }
    try {
      const stat = statSync(file)
      items.push({
        id: entry.name.replace(/^session-/, ''),
        dirName: entry.name,
        file,
        mtimeMs: stat.mtimeMs,
        size: stat.size
      })
    } catch {
      // 忽略不可读的会话文件
    }
  }
  return items.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

function rootSessionItems(root, targetCwd, encoded) {
  return root.layout === 'dsh'
    ? listDshProjectSessions(join(root.dir, dshProjectKey(targetCwd)))
    : listJsonl(join(root.dir, encoded))
}

export function listSessions({ cwd, source = 'auto', limit = 12 } = {}) {
  const targetCwd = resolve(cwd || process.cwd())
  const encoded = encodeProjectDir(targetCwd)
  const results = []
  for (const root of rootsFor(source)) {
    for (const item of rootSessionItems(root, targetCwd, encoded)) {
      results.push({ ...item, source: root.name })
    }
  }
  results.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return results.slice(0, limit)
}

function findSessionById(prefix, source) {
  const candidates = []
  for (const root of rootsFor(source)) {
    if (!existsSync(root.dir)) {
      continue
    }
    let projectDirs = []
    try {
      projectDirs = readdirSync(root.dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(root.dir, entry.name))
    } catch {
      continue
    }
    for (const dir of projectDirs) {
      const items = root.layout === 'dsh' ? listDshProjectSessions(dir) : listJsonl(dir)
      for (const item of items) {
        const name = item.dirName || basename(item.file, '.jsonl')
        if (item.id.startsWith(prefix) || name.startsWith(prefix)) {
          candidates.push({ ...item, source: root.name })
        }
      }
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return candidates
}

export function resolveSessionCandidates({ session, cwd, source = 'auto' } = {}) {
  if (session) {
    const maybePath = isAbsolute(session) ? session : resolve(session)
    if (existsSync(maybePath)) {
      let sessionSource = 'codebuddy'
      if (maybePath.includes('.workbuddy')) {
        sessionSource = 'workbuddy'
      } else if (/[\\/]\.dsh[\\/]/.test(maybePath)) {
        sessionSource = 'dsh'
      }
      return [{ file: maybePath, mtimeMs: statSync(maybePath).mtimeMs, source: sessionSource }]
    }
    const byId = findSessionById(session, source)
    if (byId.length === 0) {
      throw new Error(`未找到会话：${session}`)
    }
    return byId
  }
  const targetCwd = resolve(cwd || process.cwd())
  const encoded = encodeProjectDir(targetCwd)
  const candidates = []
  for (const root of rootsFor(source)) {
    for (const item of rootSessionItems(root, targetCwd, encoded)) {
      if (item.size > 0) {
        candidates.push({ ...item, source: root.name })
      }
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return candidates
}

export function resolveSession({ session, cwd, source = 'auto' } = {}) {
  const candidates = resolveSessionCandidates({ session, cwd, source })
  if (candidates.length === 0) {
    const where = resolve(cwd || process.cwd())
    throw new Error(`未找到该项目的会话记录：${where}（可用 --session <id|文件> 指定）`)
  }
  for (const candidate of candidates.slice(0, 30)) {
    const parsed = parseSession(candidate.file)
    if (parsed.turns.length > 0) {
      return { ...parsed, source: candidate.source, mtimeMs: candidate.mtimeMs }
    }
  }
  const first = parseSession(candidates[0].file)
  return { ...first, source: candidates[0].source, mtimeMs: candidates[0].mtimeMs }
}

export function resolveSessions({ session, cwd, source = 'auto' } = {}) {
  const candidates = resolveSessionCandidates({ session, cwd, source })
  const result = []
  for (const candidate of candidates) {
    if (candidate.size <= 0) {
      continue
    }
    const parsed = parseSession(candidate.file)
    if (parsed.turns.length > 0) {
      result.push({ ...parsed, source: candidate.source, mtimeMs: candidate.mtimeMs })
    }
  }
  return result
}

function parseArguments(raw) {
  if (raw && typeof raw === 'object') {
    return raw
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        return parsed
      }
    } catch {
      return { _raw: raw }
    }
  }
  return {}
}

function resultText(record) {
  if (!record) {
    return ''
  }
  const out = record.output
  if (typeof out === 'string') {
    return out
  }
  if (out && typeof out === 'object') {
    if (typeof out.text === 'string') {
      return out.text
    }
    if (Array.isArray(out.content)) {
      return out.content
        .map((item) => (typeof item === 'string' ? item : item?.text ?? ''))
        .join('\n')
    }
  }
  if (record.error) {
    return String(record.error)
  }
  return ''
}

function extractReasoningText(record) {
  const pick = (items) =>
    (Array.isArray(items) ? items : [])
      .map((item) => (typeof item === 'string' ? item : item?.text ?? ''))
      .filter(Boolean)
      .join('\n')
  const fromRaw = pick(record.rawContent)
  if (fromRaw) {
    return fromRaw
  }
  return pick(record.content)
}

function extractSkillCommands(command) {
  if (typeof command !== 'string' || !command) {
    return []
  }
  const hits = []
  SKILL_CLI_RE.lastIndex = 0
  let match
  while ((match = SKILL_CLI_RE.exec(command))) {
    hits.push({ index: match.index, subcommand: match[1] })
  }
  // 兼容 SK=.../cli.mjs && node $SK read 这类 shell 变量调用
  const variableRe = /(?:^|[\s;&|])([A-Za-z_][A-Za-z0-9_]*)=["']?[^\s;&|"']*cli\.mjs["']?/g
  const variableNames = new Set()
  while ((match = variableRe.exec(command))) {
    variableNames.add(match[1])
  }
  for (const name of variableNames) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const useRe = new RegExp(`\\$(?:\\{${escaped}\\}|${escaped})["']?\\s+([A-Za-z][\\w-]*)`, 'g')
    while ((match = useRe.exec(command))) {
      hits.push({ index: match.index, subcommand: match[1] })
    }
  }
  hits.sort((a, b) => a.index - b.index)
  return hits.map((hit) => hit.subcommand)
}

function extractFlagValue(text, flag) {
  if (!text) {
    return null
  }
  const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`${escaped}\\s+(?:"([^"]*)"|'([^']*)'|(\\S+))`).exec(text)
  if (!match) {
    return null
  }
  return match[1] ?? match[2] ?? match[3] ?? null
}

function argvFlagValue(argv, flag) {
  if (!Array.isArray(argv)) {
    return null
  }
  for (let index = 0; index < argv.length; index++) {
    const item = String(argv[index])
    if (item === flag && index + 1 < argv.length) {
      return String(argv[index + 1])
    }
    if (item.startsWith(`${flag}=`)) {
      return item.slice(flag.length + 1)
    }
  }
  return null
}

function extractPersistedOutput(text) {
  const match = /Full output saved to:\s*([^\r\n]+)/.exec(text || '')
  if (!match) {
    return null
  }
  const file = match[1].trim()
  try {
    if (!existsSync(file) || statSync(file).size > 5 * 1024 * 1024) {
      return { path: file, content: null }
    }
    return { path: file, content: readFileSync(file, 'utf8') }
  } catch {
    return { path: file, content: null }
  }
}

function firstNumber(...values) {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value
    }
  }
  return 0
}

function usageToTokens(usage) {
  const cacheHit = firstNumber(
    usage.prompt_cache_hit_tokens,
    usage.prompt_tokens_details?.cached_tokens,
    usage.cached_tokens,
    usage.cacheReadTokens,
    usage.cache_read_tokens
  )
  const cacheWrite = firstNumber(usage.cacheWriteTokens, usage.cache_write_tokens)
  const rawPrompt = firstNumber(usage.prompt_tokens, usage.input_tokens, usage.inputTokens)
  const camelCase =
    usage.inputTokens != null || usage.outputTokens != null || usage.cacheReadTokens != null
  // codebuddy 的 prompt_tokens 已包含缓存命中；dsh 的 inputTokens 与 cacheReadTokens 分离
  const prompt = camelCase ? rawPrompt + cacheHit + cacheWrite : rawPrompt
  const completion = firstNumber(usage.completion_tokens, usage.output_tokens, usage.outputTokens)
  const cacheMiss = camelCase
    ? rawPrompt + cacheWrite
    : firstNumber(usage.prompt_cache_miss_tokens, Math.max(0, prompt - cacheHit))
  const reasoning = firstNumber(
    usage.completion_tokens_details?.reasoning_tokens,
    usage.completion_thinking_tokens,
    usage.reasoningTokens
  )
  let modelDurationMs = 0
  if (Array.isArray(usage.model_calls)) {
    for (const call of usage.model_calls) {
      if (typeof call.duration_ms === 'number') {
        modelDurationMs += call.duration_ms
      }
    }
  }
  return {
    prompt,
    completion,
    reasoning,
    cacheHit,
    cacheMiss,
    total: firstNumber(usage.total_tokens, usage.totalTokens, prompt + completion),
    credit: firstNumber(usage.credit),
    modelDurationMs
  }
}

function collectTokens(events) {
  const usageByStep = new Map()
  for (const event of events) {
    const pd = event.providerData
    if (!pd) {
      continue
    }
    const usage = pd.rawUsage || pd.providerUsage || pd.usage
    if (!usage || typeof usage !== 'object') {
      continue
    }
    const key = pd.messageId || `${pd.conversationRequestId || ''}:${pd.stepSeq ?? event.id}`
    if (!usageByStep.has(key)) {
      usageByStep.set(key, usage)
    }
  }
  const tokens = {
    steps: usageByStep.size,
    prompt: 0,
    completion: 0,
    reasoning: 0,
    cacheHit: 0,
    cacheMiss: 0,
    total: 0,
    credit: 0,
    modelDurationMs: 0
  }
  const sumKeys = ['prompt', 'completion', 'reasoning', 'cacheHit', 'cacheMiss', 'total', 'credit', 'modelDurationMs']
  for (const usage of usageByStep.values()) {
    const one = usageToTokens(usage)
    for (const key of sumKeys) {
      tokens[key] += one[key]
    }
  }
  return tokens
}

// 按 messageId/stepSeq 把同一次模型下发的多条 function_call 归为一批。
// token 随批次只上报一次（通常挂在该批最后一条 call 上），因此按批去重取一份快照。
function collectBatches(events, startTs, calls) {
  const batches = []
  const byKey = new Map()
  const callIdToBatch = new Map()
  for (const event of events) {
    if (event.type !== 'function_call') {
      continue
    }
    const pd = event.providerData || {}
    const key = pd.messageId || `${pd.conversationRequestId || ''}:${pd.stepSeq ?? event.id}`
    let batch = byKey.get(key)
    if (!batch) {
      batch = {
        key,
        stepSeq: pd.stepSeq ?? null,
        messageId: pd.messageId ?? null,
        conversationRequestId: pd.conversationRequestId ?? null,
        ts: recordTimestamp(event),
        offsetMs: Math.max(0, recordTimestamp(event) - startTs),
        calls: [],
        token: null
      }
      byKey.set(key, batch)
      batches.push(batch)
    }
    const usage = pd.rawUsage || pd.providerUsage || pd.usage
    if (usage && typeof usage === 'object' && !batch.token) {
      batch.token = usageToTokens(usage)
    }
    const callId = event.callId ?? null
    batch.calls.push({
      callId,
      name: event.name || 'unknown',
      args: parseArguments(event.arguments)
    })
    if (callId) {
      callIdToBatch.set(callId, batch)
    }
  }
  batches.forEach((batch, index) => {
    batch.index = index + 1
  })
  for (const call of calls) {
    const batch = call.callId ? callIdToBatch.get(call.callId) : null
    call.batchIndex = batch ? batch.index : null
  }
  return batches
}

export function loadRuns(cwd, explicitRuns) {
  const file = explicitRuns
    ? resolve(explicitRuns)
    : cwd
      ? join(resolve(cwd), '.deep9999-skill', 'runs.jsonl')
      : null
  if (!file || !existsSync(file)) {
    return { file, available: false, entries: [] }
  }
  const entries = readJsonl(file)
    .map((entry) => ({
      ...entry,
      timeMs: Date.parse(entry.time)
    }))
    .filter((entry) => Number.isFinite(entry.timeMs))
  return { file, available: true, entries }
}

export function buildTurn(session, turn, nextTurn, runs, options = {}) {
  const events = turn.events
  const startTs = turn.startTs
  const endTs = maxTimestamp(events, startTs)
  const nextStart = nextTurn ? nextTurn.startTs : null
  const runWindowEnd = nextStart ? nextStart - 1 : endTs + 1500
  const turnRuns = runs.available
    ? runs.entries.filter(
        (entry) => entry.timeMs >= startTs - 500 && entry.timeMs <= runWindowEnd
      )
    : []

  const resultsByCallId = new Map()
  for (const event of events) {
    if (event.type === 'function_call_result' && event.callId) {
      resultsByCallId.set(event.callId, event)
    }
  }

  const calls = []
  const quickSkillCommands = []
  const assistant = []
  const reasoning = []
  let context = null

  for (const event of events) {
    if (event.type === 'function_call') {
      const args = parseArguments(event.arguments)
      const result = resultsByCallId.get(event.callId) || null
      const command = typeof args.command === 'string' ? args.command : ''
      const skillCommands = /^bash$/i.test(String(event.name || '')) ? extractSkillCommands(command) : []
      const textResult = resultText(result)
      const persisted = extractPersistedOutput(textResult)
      const rawExit =
        result?.providerData?.toolResult?.rawResponse?.exitCode ??
        result?.providerData?.rawResponse?.exitCode
      const textExit =
        /\bExit Code:\s*(-?\d+)/.exec(textResult) ||
        /\[exit code:\s*(-?\d+)\]/i.exec(textResult)
      const exitCode =
        typeof rawExit === 'number'
          ? rawExit
          : textExit
            ? Number(textExit[1])
            : null
      const call = {
        ts: recordTimestamp(event),
        offsetMs: Math.max(0, recordTimestamp(event) - startTs),
        callId: event.callId ?? null,
        name: event.name || 'unknown',
        args,
        command,
        skillCommands,
        status: result?.status || (result ? 'completed' : 'missing'),
        exitCode,
        resultText: textResult,
        outputText: persisted?.content ?? textResult,
        persistedOutputPath: persisted?.path ?? null,
        outputFromPersisted: Boolean(persisted?.content),
        stepSeq: event.providerData?.stepSeq ?? null,
        messageId: event.providerData?.messageId ?? null
      }
      calls.push(call)
      for (const subcommand of skillCommands) {
        quickSkillCommands.push({
          subcommand,
          ts: call.ts,
          offsetMs: call.offsetMs,
          command
        })
      }
    } else if (event.type === 'reasoning') {
      const text = extractReasoningText(event)
      if (text) {
        reasoning.push({
          ts: recordTimestamp(event),
          offsetMs: Math.max(0, recordTimestamp(event) - startTs),
          stepSeq: event.providerData?.stepSeq ?? null,
          text
        })
      }
    } else if (event.type === 'message' && event.role === 'assistant') {
      const text = (Array.isArray(event.content) ? event.content : [])
        .filter((part) => part && (part.type === 'output_text' || part.type === 'text'))
        .map((part) => part.text || '')
        .join('')
        .trim()
      if (text) {
        assistant.push({
          ts: recordTimestamp(event),
          offsetMs: Math.max(0, recordTimestamp(event) - startTs),
          text
        })
      }
    } else if (event.type === 'context-usage') {
      context = {
        ts: recordTimestamp(event),
        contextTokens: event.contextTokens ?? null,
        usageByCategory: event.usageByCategory || null
      }
    }
  }

  const skillLoadCalls = calls.filter(
    (call) =>
      /^skill$/i.test(String(call.name || '')) &&
      /d9coder|deep9999/i.test(
        String(call.args.skill ?? call.args.name ?? JSON.stringify(call.args))
      )
  )
  const skillToolLoaded =
    skillLoadCalls.length > 0 || /(?:^|\s)\/(?:d9coder|deep9999)(?:-skill)?\b/i.test(turn.user.text)
  const skillCliUsed = quickSkillCommands.length > 0
  const skillLoaded = skillToolLoaded || skillCliUsed
  const nativeEditCalls = calls
    .filter((call) => NATIVE_EDIT_TOOLS.has(String(call.name || '').toLowerCase()))
    .map((call) => ({
      name: call.name,
      path: call.args.file_path || call.args.path || '',
      blocked: call.resultText.includes('已拦截原生'),
      status: call.status
    }))
  const nativeReadSearchCalls = calls.filter((call) =>
    NATIVE_READ_TOOLS.has(String(call.name || '').toLowerCase())
  )

  const runCommands = turnRuns.map((entry) => entry.command || '')
  const callCommands = quickSkillCommands.map((item) => item.subcommand)
  const commandList = callCommands.length > 0 ? callCommands : runCommands
  const firstSkillCommand = commandList[0] ?? null
  const runsAvailable = runs.available
  const scanRuns = turnRuns.filter((entry) => entry.command === 'scan')
  const scanCallCount = callCommands.filter((cmd) => cmd === 'scan').length
  const scanCount = runsAvailable && turnRuns.length > 0 ? scanRuns.length : scanCallCount
  const firstScanRun = scanRuns[0] || turnRuns.find((entry) => entry.command === 'scan')
  let scanKeywords = firstScanRun
    ? argvFlagValue(firstScanRun.argv, '--keywords') ||
      argvFlagValue(firstScanRun.argv, '--query')
    : null
  if (!scanKeywords) {
    const scanCall = calls.find(
      (call) => call.skillCommands.includes('scan') && call.command
    )
    if (scanCall) {
      scanKeywords =
        extractFlagValue(scanCall.command, '--keywords') ||
        extractFlagValue(scanCall.command, '--query')
    }
  }

  const failedRuns = turnRuns.filter(
    (entry) => entry.exitCode !== 0 || entry.error
  )
  // 把 Bash 里的每条 skill CLI 子命令对应到 runs.jsonl 记录，便于查看单次调用耗时和字节数
  const usedRunIndexes = new Set()
  for (const call of calls) {
    if (call.skillCommands.length === 0) {
      call.skillInvocations = []
      continue
    }
    call.skillInvocations = call.skillCommands.map((subcommand) => {
      let runIndex = turnRuns.findIndex(
        (entry, index) =>
          !usedRunIndexes.has(index) &&
          entry.command === subcommand &&
          entry.timeMs >= call.ts - 2000
      )
      if (runIndex < 0) {
        runIndex = turnRuns.findIndex(
          (entry, index) => !usedRunIndexes.has(index) && entry.command === subcommand
        )
      }
      let run = null
      if (runIndex >= 0) {
        usedRunIndexes.add(runIndex)
        const entry = turnRuns[runIndex]
        run = {
          timeMs: entry.timeMs,
          time: entry.time,
          command: entry.command,
          argv: entry.argv || [],
          durationMs: entry.durationMs ?? null,
          exitCode: entry.exitCode ?? null,
          stdoutBytes: entry.stdoutBytes ?? null,
          error: entry.error || null
        }
      }
      return { subcommand, run }
    })
  }
  const touchedFiles = new Set()
  for (const entry of turnRuns) {
    if (entry.command !== 'patch') {
      continue
    }
    const path = argvFlagValue(entry.argv, '--path')
    if (path) {
      touchedFiles.add(path)
    }
  }
  if (touchedFiles.size === 0) {
    for (const call of calls) {
      if (
        /^bash$/i.test(String(call.name || '')) &&
        call.skillCommands.includes('patch') &&
        call.command
      ) {
        const path = extractFlagValue(call.command, '--path')
        if (path) {
          touchedFiles.add(path)
        }
      }
    }
  }
  for (const edit of nativeEditCalls) {
    if (edit.path) {
      touchedFiles.add(edit.path)
    }
  }

  const commandStats = {}
  for (const entry of turnRuns) {
    const key = entry.command || 'unknown'
    commandStats[key] = (commandStats[key] || 0) + 1
  }
  if (turnRuns.length === 0 && callCommands.length > 0) {
    for (const cmd of callCommands) {
      commandStats[cmd] = (commandStats[cmd] || 0) + 1
    }
  }

  const tokens = collectTokens(events)
  const batches = collectBatches(events, startTs, calls)
  const diagnostics = {
    skillLoaded,
    skillToolLoaded,
    skillCliUsed,
    skillLoadCount: skillLoadCalls.length,
    skillLoadOffsetMs: skillLoadCalls.length > 0 ? skillLoadCalls[0].offsetMs : null,
    skillCliCallCount: callCommands.length,
    skillRunCount: turnRuns.length,
    runsAvailable,
    firstSkillCommand,
    firstSkillCommandOffsetMs: quickSkillCommands.length > 0 ? quickSkillCommands[0].offsetMs : null,
    scanFirst: firstSkillCommand === 'scan',
    scanCount,
    scanKeywords,
    failedRuns: failedRuns.length,
    nativeEditCount: nativeEditCalls.length,
    nativeReadSearchCount: nativeReadSearchCalls.length,
    hookBlockedCount: nativeEditCalls.filter((edit) => edit.blocked).length
  }

  return {
    index: turn.index,
    startTs,
    endTs,
    durationMs: Math.max(0, endTs - startTs),
    question: turn.user.text,
    attachments: {
      images: turn.user.imageCount,
      imagePaths: turn.user.imagePaths
    },
    injected: turn.injected,
    calls,
    quickSkillCommands,
    runs: turnRuns,
    commandStats,
    touchedFiles: [...touchedFiles],
    failedRuns,
    assistant,
    finalAssistant: assistant.length > 0 ? assistant[assistant.length - 1] : null,
    reasoning,
    context,
    tokens,
    batches,
    diagnostics
  }
}

export function resolveRequestedTurns(sessions, runs, options) {
  const list = Array.isArray(sessions) ? sessions : [sessions]
  const all = []
  // 会话按修改时间从旧到新、会话内按提问顺序展开：最后一条即当前项目最新 QA
  for (const session of [...list].sort((a, b) => (a.mtimeMs || 0) - (b.mtimeMs || 0))) {
    session.turns.forEach((turn, index) => {
      const built = buildTurn(session, turn, session.turns[index + 1] || null, runs, options)
      all.push({
        ...built,
        globalIndex: all.length + 1,
        sessionId: session.id,
        sessionFile: session.file,
        sessionTitle: session.title,
        sessionQaCount: session.turns.length
      })
    })
  }
  if (all.length === 0) {
    return { all, selected: [] }
  }
  const qaOption = options.qa
  const question = options.question
  if (question) {
    const matches = all.filter((turn) =>
      turn.question.toLowerCase().includes(String(question).toLowerCase())
    )
    if (matches.length === 0) {
      throw new Error(`没有找到包含「${question}」的 QA`)
    }
    return { all, selected: [matches[matches.length - 1]] }
  }
  if (qaOption === 'all') {
    return { all, selected: all }
  }
  let value = qaOption
  for (const arg of options.positional || []) {
    if (value == null && /^(?:latest|last|all|\d+)$/i.test(String(arg))) {
      value = String(arg)
    }
  }
  if (value == null || value === true || value === '' || /^(?:latest|last)$/i.test(String(value))) {
    return { all, selected: [all[all.length - 1]] }
  }
  const number = Number(value)
  if (!Number.isInteger(number) || number < 0 || number >= all.length) {
    throw new Error(`QA 编号无效：${value}（当前共 ${all.length} 个，--qa 1 表示倒数第 2 条，可用 --list 查看）`)
  }
  // --qa 0 等价 latest，--qa 1 倒数第 2 条，--qa 2 倒数第 3 条
  return { all, selected: [all[all.length - 1 - number]] }
}
