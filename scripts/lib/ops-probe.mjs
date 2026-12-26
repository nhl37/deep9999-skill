import { execFile } from 'node:child_process'
import { open, readdir, readFile, stat, statfs } from 'node:fs/promises'
import os, { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

const MAX_RESULT_CHARS = 12_000
const MAX_CMD_BUFFER = 2 * 1024 * 1024
const CMD_TIMEOUT_MS = 10_000
const MAX_HTTP_URLS = 5
const MAX_LOG_TAIL_BYTES = 256 * 1024
const HTTP_SPEED_SAMPLE_BYTES = 1024 * 1024
const HTTP_SPEED_SAMPLE_MS = 2500
const HTTP_BODY_READ_MS = 5000
const HTTP_BODY_DEFAULT_BYTES = 12_000
const HTTP_BODY_MAX_BYTES = 64_000
const MAX_HTTP_RESULT_CHARS = 24_000
const MAX_WAIT_SEC = 180
const WAIT_POLL_MS = 1000
const MAX_FILE_BYTES = 4 * 1024 * 1024
const MAX_READ_LINES = 200
const MAX_SEARCH_MATCHES = 200
const MAX_LIST_ENTRIES = 300
const MAX_SCAN_FILES = 2000
const MAX_SEARCH_DEPTH = 6

/** 固定参数执行外部命令，不经过 shell，避免把模型给的参数拼进命令行。 */
function runCommand(file, args, signal, timeoutMs = CMD_TIMEOUT_MS) {
  return new Promise((resolveResult) => {
    let settled = false
    let timedOut = false
    let timer
    const finish = (result) => {
      if (settled) {
        return
      }
      settled = true
      if (timer) {
        clearTimeout(timer)
      }
      signal.removeEventListener('abort', onAbort)
      resolveResult(result)
    }
    const child = execFile(
      file,
      args,
      { encoding: 'utf8', maxBuffer: MAX_CMD_BUFFER, windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) {
          finish({ ok: true, stdout: stdout ?? '', stderr: stderr ?? '' })
          return
        }
        const code = error.code
        finish({
          ok: false,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
          missing: code === 'ENOENT',
          code,
          timedOut,
          aborted: signal.aborted,
          message: error.message
        })
      }
    )
    const onAbort = () => {
      child.kill('SIGKILL')
    }
    if (signal.aborted) {
      child.kill('SIGKILL')
    } else {
      signal.addEventListener('abort', onAbort, { once: true })
    }
    timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
  })
}

function clampNumber(value, fallback, min, max) {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(n)) {
    return fallback
  }
  return Math.min(max, Math.max(min, Math.floor(n)))
}

function clampText(text, max = MAX_RESULT_CHARS) {
  return text.length > max ? `${text.slice(0, max)}\n…（输出过长，已截断，共 ${text.length} 字符）` : text
}

function truncateArg(text, max) {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function formatBytes(bytes) {
  const gb = bytes / 1024 ** 3
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(seconds))
  const days = Math.floor(total / 86_400)
  const hours = Math.floor((total % 86_400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const parts = []
  if (days) parts.push(`${days} 天`)
  if (hours || days) parts.push(`${hours} 小时`)
  parts.push(`${minutes} 分钟`)
  return parts.join(' ')
}

/** 采样字节数/速度用，小文件也给可读单位。 */
function formatDataSize(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${Math.max(0, Math.round(bytes))} B`
}

function formatSpeed(bytesPerSec) {
  return bytesPerSec > 0 ? `${formatDataSize(bytesPerSec)}/s` : ''
}

function formatTime(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 把简单的 glob（* / ** / ?）转成正则，仅用于 file search 的 include 过滤。 */
function globToRegExp(glob) {
  let out = ''
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        i++
        if (glob[i + 1] === '/') {
          i++
          out += '(?:.*/)?'
        } else {
          out += '.*'
        }
      } else {
        out += '[^/]*'
      }
    } else if (ch === '?') {
      out += '[^/]'
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
  }
  return new RegExp(`^${out}$`, 'i')
}

/** 可被用户停止生成打断的等待。 */
function sleep(ms, signal) {
  return new Promise((resolveSleep) => {
    if (signal.aborted) {
      resolveSleep()
      return
    }
    let timer
    const onAbort = () => {
      if (timer) {
        clearTimeout(timer)
      }
      resolveSleep()
    }
    timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolveSleep()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM 说明进程存在但当前用户无权发信号。
    return error.code === 'EPERM'
  }
}

async function distroName() {
  if (process.platform !== 'linux') {
    return ''
  }
  try {
    const text = await readFile('/etc/os-release', 'utf8')
    const match = text.match(/^PRETTY_NAME="?([^"\n]+)"?$/m)
    return match ? match[1].trim() : ''
  } catch {
    return ''
  }
}

async function probeSystem(signal) {
  if (signal.aborted) {
    throw new Error('aborted')
  }
  const lines = []
  const distro = await distroName()
  lines.push(
    `系统：${distro ? `${distro} · ` : ''}${os.type()} ${os.release()} (${os.platform()}/${os.arch()})`
  )
  lines.push(`主机：${os.hostname()} · 运行 ${formatDuration(os.uptime())}`)
  const cpus = os.cpus()
  if (cpus.length > 0) {
    lines.push(`CPU：${cpus.length} 核 · ${cpus[0].model.trim()}`)
  }
  const total = os.totalmem()
  const free = os.freemem()
  const used = total - free
  lines.push(
    `内存：已用 ${formatBytes(used)} / 总计 ${formatBytes(total)}（${((used / total) * 100).toFixed(1)}%）`
  )
  if (process.platform !== 'win32') {
    const load = os.loadavg()
    lines.push(`负载：${load.map((n) => n.toFixed(2)).join(' / ')}`)
  }
  try {
    const diskPath = process.platform === 'win32' ? process.cwd() : '/'
    const stats = await statfs(diskPath)
    const diskTotal = Number(stats.blocks) * Number(stats.bsize)
    const diskFree = Number(stats.bavail) * Number(stats.bsize)
    lines.push(
      `磁盘（${diskPath}）：可用 ${formatBytes(diskFree)} / 总计 ${formatBytes(diskTotal)}（已用 ${((1 - diskFree / diskTotal) * 100).toFixed(1)}%）`
    )
  } catch {
    // 磁盘占用拿不到不影响其它系统信息
  }
  return lines.join('\n')
}

async function probeProcess(pattern, limit, signal) {
  const terms = pattern
    .split('|')
    .map((term) => term.trim().toLowerCase())
    .filter(Boolean)
  const matches = (text) => {
    if (terms.length === 0) {
      return true
    }
    const lower = text.toLowerCase()
    return terms.some((term) => lower.includes(term))
  }
  if (process.platform === 'win32') {
    const res = await runCommand('tasklist', ['/FO', 'CSV', '/NH'], signal)
    if (!res.ok) {
      return `查询进程失败：${res.timedOut ? '超时' : res.message || res.stderr}`
    }
    const rows = res.stdout
      .split(/\r?\n/)
      .map((line) => line.match(/"([^"]*)","([^"]*)","([^"]*)","([^"]*)","([^"]*)"/))
      .filter((m) => Boolean(m))
      .map((m) => ({
        image: m[1],
        pid: m[2],
        mem: Number(m[5].replace(/[^\d]/g, '')) || 0
      }))
      .filter((row) => matches(row.image))
      .sort((a, b) => b.mem - a.mem)
      .slice(0, limit)
    if (rows.length === 0) {
      return `没有找到匹配的进程${pattern ? `（${pattern}）` : ''}。`
    }
    return [
      `进程（${pattern ? `匹配「${pattern}」` : '按内存占用'}，显示 ${rows.length} 条）：`,
      ...rows.map((row) => `${row.pid}  ${row.image}  内存 ${Math.round(row.mem / 1024)} MB`)
    ].join('\n')
  }
  const res = await runCommand('ps', ['-eo', 'pid=,pcpu=,pmem=,args='], signal)
  if (!res.ok) {
    return `查询进程失败：${res.missing ? '系统没有 ps 命令' : res.timedOut ? '超时' : res.message || res.stderr}`
  }
  const rows = []
  for (const line of res.stdout.split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+)\s+([\d.]+)\s+([\d.]+)\s+(.*)$/)
    if (!match) {
      continue
    }
    const args = match[4].trim()
    if (!matches(args)) {
      continue
    }
    rows.push({
      pid: match[1],
      cpu: Number(match[2]) || 0,
      mem: Number(match[3]) || 0,
      args
    })
  }
  rows.sort((a, b) => b.cpu - a.cpu)
  const picked = rows.slice(0, limit)
  if (picked.length === 0) {
    return `没有找到匹配的进程${pattern ? `（${pattern}）` : ''}。`
  }
  return [
    `进程（${pattern ? `匹配「${pattern}」` : '按 CPU 占用'}，共 ${rows.length} 条，显示前 ${picked.length} 条）：`,
    ...picked.map(
      (row) =>
        `${row.pid}  CPU ${row.cpu.toFixed(1)}%  MEM ${row.mem.toFixed(1)}%  ${truncateArg(row.args, 180)}`
    )
  ].join('\n')
}

async function probePort(port, signal) {
  let lines = []
  if (process.platform === 'win32') {
    const res = await runCommand('netstat', ['-ano', '-p', 'TCP'], signal)
    if (!res.ok) {
      return `查询端口失败：${res.timedOut ? '超时' : res.message || res.stderr}`
    }
    lines = res.stdout
      .split(/\r?\n/)
      .filter((line) => /\bLISTENING\b/i.test(line))
  } else if (process.platform === 'darwin') {
    const res = await runCommand('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], signal)
    if (!res.ok) {
      return `查询端口失败：${res.missing ? '系统没有 lsof 命令' : res.timedOut ? '超时' : res.message || res.stderr}`
    }
    lines = res.stdout.split(/\r?\n/).slice(1)
  } else {
    let res = await runCommand('ss', ['-ltnp'], signal)
    if (!res.ok && res.missing) {
      res = await runCommand('netstat', ['-ltnp'], signal)
    }
    if (!res.ok) {
      return `查询端口失败：${res.missing ? '系统没有 ss/netstat 命令' : res.timedOut ? '超时' : res.message || res.stderr}`
    }
    lines = res.stdout
      .split(/\r?\n/)
      .slice(1)
  }
  const cleaned = lines
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() && !/^(COMMAND|Proto|Netid|State|Active)/i.test(line.trim()))
  const filtered =
    port === undefined
      ? cleaned
      : cleaned.filter((line) => new RegExp(`:${port}(?=\\s|$)`).test(line))
  if (filtered.length === 0) {
    return `没有找到监听端口${port === undefined ? '' : `（端口 ${port}）`}。`
  }
  const shown = filtered.slice(0, 80)
  return [
    `监听端口${port === undefined ? '' : `（端口 ${port}）`}，共 ${filtered.length} 条${filtered.length > shown.length ? `，显示前 ${shown.length} 条` : ''}：`,
    ...shown
  ].join('\n')
}

function describeFetchError(error) {
  if (!(error instanceof Error)) {
    return String(error)
  }
  const cause = error.cause
  const code = cause?.code ? `${cause.code} ` : ''
  return `${code}${cause?.message || error.message}`
}

/** 读一小段响应体估算下载速度，最多 1MB / 2.5 秒，避免把大文件整个拉下来。 */
async function sampleBody(response, signal) {
  const body = response.body
  if (!body) {
    return { bytes: 0, ms: 0 }
  }
  const reader = body.getReader()
  const started = Date.now()
  let bytes = 0
  try {
    while (bytes < HTTP_SPEED_SAMPLE_BYTES) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (value) {
        bytes += value.byteLength
      }
      if (Date.now() - started >= HTTP_SPEED_SAMPLE_MS || signal.aborted) {
        break
      }
    }
  } catch {
    // 采样超时或中断时按已读字节估算。
  } finally {
    void reader.cancel().catch(() => {})
  }
  return { bytes, ms: Math.max(1, Date.now() - started) }
}

/** 读响应体正文（最多 maxBytes 字节 / 5 秒），同时统计下载字节用于估算速度。 */
async function collectBody(response, signal, maxBytes) {
  const body = response.body
  if (!body) {
    return { bytes: 0, ms: 0, text: '', truncated: false, binary: false }
  }
  const reader = body.getReader()
  const started = Date.now()
  const chunks = []
  let kept = 0
  let bytes = 0
  let truncated = false
  try {
    while (true) {
      if (signal.aborted) {
        break
      }
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (!value) {
        continue
      }
      bytes += value.byteLength
      if (kept < maxBytes) {
        const take = Math.min(value.byteLength, maxBytes - kept)
        chunks.push(Buffer.from(value.subarray(0, take)))
        kept += take
        if (take < value.byteLength) {
          truncated = true
          break
        }
      } else {
        truncated = true
        break
      }
      if (Date.now() - started >= HTTP_BODY_READ_MS) {
        truncated = true
        break
      }
    }
  } catch {
    // 读取超时或中断时按已取到的部分展示
  } finally {
    void reader.cancel().catch(() => {})
  }
  const buffer = Buffer.concat(chunks)
  const binary = buffer.subarray(0, 1024).includes(0)
  return {
    bytes,
    ms: Math.max(1, Date.now() - started),
    text: binary ? '' : buffer.toString('utf8'),
    truncated,
    binary
  }
}

function formatHttpBody(body, options) {
  // 验证式：只给结论，不输出任何正文行（二进制/乱码都不会刷屏）。
  if (options.verify) {
    if (options.bodyRegex) {
      const lines = body.binary ? [] : body.text.replace(/\r\n/g, '\n').split('\n')
      let hits = 0
      for (const line of lines) {
        if (options.bodyRegex.test(line)) {
          hits++
        }
      }
      return `\n验证：响应体${body.binary ? '为二进制' : `共 ${lines.length} 行`}，命中「${options.bodyPattern}」${hits} 行${body.truncated ? `（仅读前 ${options.maxBytes} 字节）` : ''}；正文未输出`
    }
    return `\n验证：响应体${body.binary ? '为二进制' : '已读取'}，正文未输出${body.truncated ? `（仅读前 ${options.maxBytes} 字节）` : ''}`
  }
  if (body.binary) {
    return '\n（响应体是二进制内容，未展示）'
  }
  const lines = body.text.replace(/\r\n/g, '\n').split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  if (options.bodyRegex) {
    const hits = []
    for (let i = 0; i < lines.length; i++) {
      if (options.bodyRegex.test(lines[i])) {
        hits.push(`${i + 1}: ${truncateArg(lines[i], 500)}`)
        if (hits.length >= 200) {
          break
        }
      }
    }
    const head = `--- 响应体命中「${options.bodyPattern}」（${hits.length}${hits.length >= 200 ? '+' : ''}/${lines.length} 行${
      body.truncated ? `，仅读取前 ${options.maxBytes} 字节` : ''
    }）---`
    return hits.length > 0 ? `\n${head}\n${hits.join('\n')}` : `\n${head}\n无匹配行`
  }
  if (!body.text) {
    return '\n--- 响应体为空 ---'
  }
  const note = body.truncated
    ? `（已截断至 ${options.maxBytes} 字节，可增大 maxBytes 或传 bodyPattern 只看命中行）`
    : ''
  return `\n--- 响应体${note} ---\n${body.text}`
}

/** 只请求传入的地址并测速返回，不做任何第三方镜像改写。 */
async function probeHttpUrl(url, timeoutMs, signal, options) {
  const started = Date.now()
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const onAbort = () => controller.abort()
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'user-agent': 'deep9999-ops-probe', accept: '*/*' },
      signal: controller.signal
    })
    const ms = Date.now() - started
    const contentType = response.headers.get('content-type')?.split(';')[0].trim()
    const length = response.headers.get('content-length')
    const redirect = response.redirected ? `（跳转到 ${response.url}）` : ''
    const head = [
      `${url} → HTTP ${response.status} ${response.statusText}${redirect}`,
      `响应 ${ms}ms`,
      contentType || '',
      length ? `大小 ${length}B` : ''
    ].filter(Boolean)
    if (options.includeBody || options.verify) {
      const collected = await collectBody(response, controller.signal, options.maxBytes)
      const speed =
        collected.bytes > 0
          ? formatSpeed(collected.bytes / Math.max(1, collected.ms / 1000))
          : ''
      const meta = [
        ...head,
        collected.bytes > 0
          ? `读取 ${formatDataSize(Math.min(collected.bytes, options.maxBytes))} / ${collected.ms}ms`
          : '',
        speed ? `速度 ${speed}` : '',
        timedOut ? '读取超时' : ''
      ].filter(Boolean)
      return `${meta.join(' · ')}${formatHttpBody(collected, options)}`
    }
    const sample = await sampleBody(response, controller.signal)
    const speed = sample.bytes > 0 ? formatSpeed(sample.bytes / (sample.ms / 1000)) : ''
    const parts = [
      ...head,
      sample.bytes > 0 ? `采样 ${formatDataSize(sample.bytes)} / ${sample.ms}ms` : '',
      speed ? `下载 ${speed}` : '',
      timedOut ? '测速采样超时' : ''
    ]
    return parts.filter(Boolean).join(' · ')
  } catch (error) {
    const ms = Date.now() - started
    const message = timedOut
      ? `超时（${timeoutMs}ms）`
      : signal.aborted
        ? '已取消'
        : describeFetchError(error)
    return `${url} → 失败：${message || '未知错误'} · ${ms}ms`
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}

async function probeHttp(args, signal) {
  const urls = []
  const pushUrl = (value) => {
    if (typeof value === 'string' && value.trim()) {
      urls.push(value.trim())
    }
  }
  pushUrl(args.url)
  if (Array.isArray(args.urls)) {
    for (const item of args.urls) {
      pushUrl(item)
    }
  }
  const unique = [...new Set(urls)]
  if (unique.length === 0) {
    return { success: false, result: 'action="http" 需要 url 或 urls（1~5 个 http/https 地址）。' }
  }
  if (unique.length > MAX_HTTP_URLS) {
    return { success: false, result: `一次最多探测 ${MAX_HTTP_URLS} 个地址，请分批调用。` }
  }
  for (const url of unique) {
    try {
      const parsed = new URL(url)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { success: false, result: `只支持 http/https 地址：${url}` }
      }
    } catch {
      return { success: false, result: `地址格式无效：${url}` }
    }
  }
  const timeoutSec = clampNumber(args.timeoutSec, 8, 1, 30)
  // 显式 verify=true 时只回结论不输出正文；默认按 includeBody 返回响应体。
  const verify = args.verify === true || args.verify === 'true'
  const bodyPattern = typeof args.bodyPattern === 'string' ? args.bodyPattern.trim() : ''
  const includeBody =
    args.includeBody === true || args.includeBody === 'true' || bodyPattern.length > 0
  let bodyRegex = null
  if (bodyPattern) {
    try {
      bodyRegex = new RegExp(bodyPattern, 'i')
    } catch (error) {
      return {
        success: false,
        result: `bodyPattern 不是有效的正则表达式（JS 语法，多选一用 a|b）：${error instanceof Error ? error.message : String(error)}`
      }
    }
  }
  const options = {
    includeBody,
    maxBytes: clampNumber(args.maxBytes, HTTP_BODY_DEFAULT_BYTES, 256, HTTP_BODY_MAX_BYTES),
    bodyPattern,
    bodyRegex,
    verify
  }
  const lines = await Promise.all(
    unique.map((url) => probeHttpUrl(url, timeoutSec * 1000, signal, options))
  )
  return {
    success: true,
    result: clampText(lines.join('\n'), includeBody || verify ? MAX_HTTP_RESULT_CHARS : MAX_RESULT_CHARS)
  }
}

function expandHome(input) {
  if (input === '~') {
    return homedir()
  }
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return join(homedir(), input.slice(2))
  }
  return input
}

async function probeLog(args, signal, projectRoot) {
  const rawPath = typeof args.path === 'string' ? args.path.trim() : ''
  if (!rawPath) {
    return { success: false, result: 'action="log" 需要 path（日志文件路径）。' }
  }
  const expanded = expandHome(rawPath)
  const full = isAbsolute(expanded)
    ? expanded
    : projectRoot
      ? resolve(projectRoot, expanded)
      : resolve(expanded)
  const lines = clampNumber(args.lines, 60, 1, 300)
  const pattern = typeof args.pattern === 'string' ? args.pattern.trim().toLowerCase() : ''
  try {
    if (signal.aborted) {
      return { success: false, result: '已取消。' }
    }
    const info = await stat(full)
    if (!info.isFile()) {
      return { success: false, result: `不是日志文件：${full}` }
    }
    const start = Math.max(0, info.size - MAX_LOG_TAIL_BYTES)
    const length = info.size - start
    const buffer = Buffer.alloc(length)
    if (length > 0) {
      const handle = await open(full, 'r')
      try {
        await handle.read(buffer, 0, length, start)
      } finally {
        await handle.close()
      }
    }
    let textLines = buffer.toString('utf8').split(/\r?\n/)
    if (start > 0 && textLines.length > 0) {
      textLines.shift()
    }
    if (textLines.length > 0 && textLines[textLines.length - 1] === '') {
      textLines.pop()
    }
    if (pattern) {
      textLines = textLines.filter((line) => line.toLowerCase().includes(pattern))
    }
    const picked = textLines.slice(-lines)
    if (picked.length === 0) {
      return {
        success: true,
        result: `日志 ${full}（${info.size} 字节）没有匹配的行${pattern ? `（${pattern}）` : ''}。`
      }
    }
    return {
      success: true,
      result: clampText(
        [
          `日志 ${full}（${info.size} 字节，显示末尾 ${picked.length} 行${pattern ? `，过滤「${pattern}」` : ''}）：`,
          ...picked
        ].join('\n')
      )
    }
  } catch (error) {
    return {
      success: false,
      result: `读取日志失败：${full}（${error instanceof Error ? error.message : String(error)}）`
    }
  }
}

function resolveProbePath(rawPath, projectRoot) {
  const expanded = expandHome(rawPath)
  return isAbsolute(expanded)
    ? expanded
    : projectRoot
      ? resolve(projectRoot, expanded)
      : resolve(expanded)
}

async function readTextFile(full) {
  const info = await stat(full)
  if (!info.isFile()) {
    return { ok: false, result: `不是文件：${full}` }
  }
  if (info.size > MAX_FILE_BYTES) {
    return {
      ok: false,
      result: `文件过大（${formatDataSize(info.size)}，上限 ${formatDataSize(MAX_FILE_BYTES)}）：${full}`
    }
  }
  const buffer = await readFile(full)
  if (buffer.includes(0)) {
    return { ok: false, result: `跳过二进制文件：${full}` }
  }
  const lines = buffer.toString('utf8').split(/\r?\n/)
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  return { ok: true, lines }
}

const MAX_PATH_MATCHES = 100
const MAX_GLOB_DEPTH = 8
const MAX_FIND_RESULTS = 200

function toSlashPath(p) {
  return p.replace(/\\/g, '/')
}

function joinSlash(dir, name) {
  return dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`
}

function resolveSlashPath(raw, projectRoot) {
  const expanded = expandHome(raw)
  const absolute = isAbsolute(expanded)
    ? resolve(expanded)
    : projectRoot
      ? resolve(projectRoot, expanded)
      : resolve(expanded)
  return toSlashPath(absolute)
}

function hasGlobMagic(value) {
  return /[*?]/.test(value)
}

function segmentMatcher(segment) {
  let out = ''
  for (const ch of segment) {
    if (ch === '*') out += '[^/]*'
    else if (ch === '?') out += '[^/]'
    else out += ch.replace(/[\\^$.|+()[\]{}]/g, '\\$&')
  }
  return new RegExp(`^${out}$`, process.platform === 'win32' ? 'i' : '')
}

/** 展开 ~、相对路径与 * / ? / ** 通配，最多返回 MAX_PATH_MATCHES 个路径。 */
async function expandGlobPaths(raw, projectRoot) {
  const full = resolveSlashPath(raw, projectRoot)
  if (!hasGlobMagic(full)) {
    return { paths: [full], hadMagic: false, capped: false }
  }
  const segments = full.split('/')
  const firstMagic = segments.findIndex((seg) => seg === '**' || hasGlobMagic(seg))
  if (firstMagic < 0) {
    return { paths: [full], hadMagic: false, capped: false }
  }
  const base = segments.slice(0, firstMagic).join('/') || '/'
  const rest = segments.slice(firstMagic)
  const out = []
  const state = { dirs: 0, capped: false }
  const walk = async (dir, index, depth) => {
    if (state.capped || out.length >= MAX_PATH_MATCHES) {
      state.capped = true
      return
    }
    if (index >= rest.length) {
      out.push(dir)
      return
    }
    const segment = rest[index]
    if (segment === '**') {
      await walk(dir, index + 1, depth)
      if (depth >= MAX_GLOB_DEPTH || state.dirs >= 2000) {
        if (state.dirs >= 2000) state.capped = true
        return
      }
      let items
      try {
        items = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      state.dirs++
      for (const item of items) {
        if (out.length >= MAX_PATH_MATCHES) {
          state.capped = true
          return
        }
        if (item.name.startsWith('.') || !item.isDirectory()) continue
        await walk(joinSlash(dir, item.name), index, depth + 1)
      }
      return
    }
    if (!hasGlobMagic(segment)) {
      const next = joinSlash(dir, segment)
      if (index === rest.length - 1) {
        try {
          await stat(next)
          out.push(next)
        } catch {
          // 不存在的字面路径忽略，由调用方报告未匹配。
        }
      } else {
        try {
          const info = await stat(next)
          if (info.isDirectory()) {
            await walk(next, index + 1, depth)
          }
        } catch {
          // 同上。
        }
      }
      return
    }
    let items
    try {
      items = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    const re = segmentMatcher(segment)
    for (const item of items) {
      if (out.length >= MAX_PATH_MATCHES) {
        state.capped = true
        return
      }
      if (item.name.startsWith('.') && !segment.startsWith('.')) continue
      if (!re.test(item.name)) continue
      const next = joinSlash(dir, item.name)
      if (index === rest.length - 1) {
        out.push(next)
      } else if (item.isDirectory()) {
        await walk(next, index + 1, depth)
      }
    }
  }
  await walk(base, 0, 0)
  return { paths: out, hadMagic: true, capped: state.capped }
}

function fileInputPaths(args) {
  const list = []
  if (typeof args.path === 'string' && args.path.trim()) {
    list.push(args.path.trim())
  }
  if (Array.isArray(args.paths)) {
    for (const item of args.paths) {
      if (typeof item === 'string' && item.trim()) {
        list.push(item.trim())
      }
    }
  }
  return [...new Set(list)].slice(0, 10)
}

async function resolveFileTargets(rawPaths, projectRoot) {
  const targets = []
  const problems = []
  const seen = new Set()
  let capped = false
  for (const raw of rawPaths) {
    const expanded = await expandGlobPaths(raw, projectRoot)
    if (expanded.capped) capped = true
    if (expanded.hadMagic && expanded.paths.length === 0) {
      problems.push(`没有路径匹配 ${raw}（支持 *、?、** 通配）`)
      continue
    }
    for (const full of expanded.paths) {
      if (seen.has(full)) continue
      seen.add(full)
      try {
        targets.push({ full, info: await stat(full) })
      } catch (error) {
        problems.push(`路径不存在或无法访问：${full}`)
      }
    }
  }
  return { targets, problems, capped }
}

async function listDirectoryRows(root, depth, rows, state, signal) {
  const walk = async (dir, level, prefix) => {
    if (signal.aborted || state.truncated) return
    let items
    try {
      items = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    items.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) {
        return a.isDirectory() ? -1 : 1
      }
      return a.name.localeCompare(b.name)
    })
    for (const item of items) {
      if (signal.aborted) return
      if (rows.length >= state.limit) {
        state.truncated = true
        return
      }
      const child = joinSlash(dir, item.name)
      let type = item.isDirectory() ? 'd' : item.isFile() ? '-' : '?'
      let size = 0
      let mtime = 0
      let text
      try {
        const info = await stat(child)
        type = info.isDirectory() ? 'd' : info.isFile() ? '-' : '?'
        size = info.size
        mtime = info.mtimeMs
        text = `${type}  ${(info.isDirectory() ? '     -' : formatDataSize(info.size)).padStart(8, ' ')}  ${formatTime(new Date(info.mtimeMs))}  ${prefix}${item.name}${info.isDirectory() ? '/' : ''}`
      } catch {
        text = `?  ?  ?  ${prefix}${item.name}`
      }
      rows.push({ text, mtime, size })
      state.total++
      if (type === 'd' && level < depth) {
        await walk(child, level + 1, `${prefix}${item.name}/`)
      }
    }
  }
  await walk(root, 1, '')
}

/** 只读查看本机文件/目录：支持通配路径、分段读、正则搜索、列目录与按文件名查找。 */
async function probeFile(args, signal, projectRoot) {
  if (signal.aborted) {
    return { success: false, result: '已取消。' }
  }
  const rawPaths = fileInputPaths(args)
  if (rawPaths.length === 0) {
    return {
      success: false,
      result: 'action="file" 需要 path 或 paths（文件或目录路径，支持 ~、*、?、**）。'
    }
  }
  const rawMode = typeof args.mode === 'string' ? args.mode.trim().toLowerCase() : ''
  if (rawMode && rawMode !== 'read' && rawMode !== 'search' && rawMode !== 'list' && rawMode !== 'find') {
    return { success: false, result: 'mode 只能是 read、search、list、find。' }
  }
  const resolved = await resolveFileTargets(rawPaths, projectRoot)
  if (resolved.targets.length === 0) {
    return {
      success: false,
      result: resolved.problems.join('\n') || `路径不存在或无法访问：${rawPaths.join('、')}`
    }
  }
  const targets = resolved.targets
  const pattern = typeof args.pattern === 'string' ? args.pattern : ''
  const mode =
    rawMode ||
    (targets.length === 1
      ? targets[0].info.isDirectory()
        ? pattern
          ? 'search'
          : 'list'
        : pattern
          ? 'search'
          : 'read'
      : pattern
        ? 'search'
        : 'list')
  const scope =
    targets.length === 1 ? targets[0].full : `${targets[0].full} 等 ${targets.length} 个路径`

  if (mode === 'read') {
    if (targets.length !== 1) {
      return {
        success: false,
        result: `匹配到 ${targets.length} 个路径，mode="read" 只能读一个文件；请缩小 path 或改用 list/search/find。`
      }
    }
    const { full, info } = targets[0]
    if (!info.isFile()) {
      return { success: false, result: `mode="read" 只支持文件：${full} 不是文件。` }
    }
    const file = await readTextFile(full)
    if (!file.ok) {
      return { success: false, result: file.result }
    }
    const total = file.lines.length
    if (total === 0) {
      return { success: true, result: `文件 ${full} 为空。` }
    }
    const start = clampNumber(args.startLine, 1, 1, Number.MAX_SAFE_INTEGER)
    if (start > total) {
      return { success: true, result: `文件 ${full} 共 ${total} 行，startLine=${start} 超出范围。` }
    }
    let end
    if (args.endLine !== undefined) {
      const rawEnd = clampNumber(args.endLine, start, 1, Number.MAX_SAFE_INTEGER)
      if (rawEnd < start) {
        return { success: false, result: 'endLine 不能小于 startLine。' }
      }
      end = Math.min(rawEnd, total, start + MAX_READ_LINES - 1)
    } else {
      const count = args.lines !== undefined ? clampNumber(args.lines, 80, 1, MAX_READ_LINES) : 80
      end = Math.min(total, start + count - 1)
    }
    const picked = file.lines.slice(start - 1, end)
    const rest = total - end
    const rangeNote = end < total ? `；单次最多 ${MAX_READ_LINES} 行，后续还有 ${rest} 行` : ''
    return {
      success: true,
      result: clampText(
        [
          `文件 ${full}（共 ${total} 行，显示 ${start}-${end} 行${rangeNote}）：`,
          ...picked.map(
            (line, index) => `${String(start + index).padStart(4, ' ')}| ${truncateArg(line, 2000)}`
          )
        ].join('\n')
      )
    }
  }

  if (mode === 'list') {
    const sort = args.sort === 'mtime' || args.sort === 'size' ? args.sort : 'name'
    const sortTargets = (list) => {
      const sorted = [...list]
      if (sort === 'mtime') {
        sorted.sort((a, b) => b.info.mtimeMs - a.info.mtimeMs || a.full.localeCompare(b.full))
      } else if (sort === 'size') {
        sorted.sort((a, b) => b.info.size - a.info.size || a.full.localeCompare(b.full))
      } else {
        sorted.sort((a, b) => a.full.localeCompare(b.full))
      }
      return sorted
    }
    if (targets.every((target) => !target.info.isDirectory())) {
      const sorted = sortTargets(targets)
      return {
        success: true,
        result: clampText(
          [
            `共 ${sorted.length} 个文件${sort !== 'name' ? `（按 ${sort === 'mtime' ? '修改时间' : '大小'}倒序）` : ''}：`,
            ...sorted.map(
              (target) =>
                `文件 ${target.full} · ${formatDataSize(target.info.size)} · 修改 ${formatTime(
                  new Date(target.info.mtimeMs)
                )}`
            )
          ].join('\n')
        )
      }
    }
    const depth = clampNumber(args.depth, 1, 1, 4)
    const limit = clampNumber(args.limit, 50, 1, MAX_LIST_ENTRIES)
    const pieces = []
    const state = { total: 0, truncated: false, limit }
    for (const target of targets) {
      if (signal.aborted) return { success: false, result: '已取消。' }
      if (state.truncated) break
      if (!target.info.isDirectory()) {
        pieces.push(
          `文件 ${target.full} · ${formatDataSize(target.info.size)} · 修改 ${formatTime(
            new Date(target.info.mtimeMs)
          )}`
        )
        continue
      }
      const rows = []
      await listDirectoryRows(target.full, depth, rows, state, signal)
      if (rows.length === 0) {
        pieces.push(`目录 ${target.full} 为空。`)
        continue
      }
      const ordered =
        sort === 'name'
          ? rows
          : [...rows].sort((a, b) =>
              sort === 'mtime' ? b.mtime - a.mtime : b.size - a.size
            )
      const note = state.truncated
        ? `，仅显示前 ${ordered.length} 项（limit=${limit}，最多 ${MAX_LIST_ENTRIES}）`
        : `，共 ${ordered.length} 项`
      pieces.push(
        [`目录 ${target.full}（depth=${depth}${note}）：`, ...ordered.map((row) => row.text)].join(
          '\n'
        )
      )
    }
    return { success: true, result: clampText(pieces.join('\n')) }
  }

  if (mode === 'find') {
    const includeGlob = typeof args.include === 'string' ? args.include.trim().replace(/\\/g, '/') || '*' : '*'
    const includeRe = globToRegExp(includeGlob)
    const includeHasSlash = includeGlob.includes('/')
    const includeMatches = (rel, name) =>
      includeRe.test(includeHasSlash ? rel : name)
    const depth = clampNumber(args.depth, 4, 1, MAX_SEARCH_DEPTH)
    const limit = clampNumber(args.limit, 50, 1, MAX_FIND_RESULTS)
    const hits = []
    let dirsVisited = 0
    let capped = false
    const walk = async (root, dir, level) => {
      if (signal.aborted || hits.length >= limit || capped) return
      if (dirsVisited >= MAX_SCAN_FILES) {
        capped = true
        return
      }
      let items
      try {
        items = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      dirsVisited++
      items.sort((a, b) => a.name.localeCompare(b.name))
      for (const item of items) {
        if (signal.aborted) return
        if (hits.length >= limit) {
          capped = true
          return
        }
        if (item.isDirectory() && (item.name === '.git' || item.name === 'node_modules')) {
          continue
        }
        const child = joinSlash(dir, item.name)
        const rel = child.slice(root.length + 1)
        if (includeMatches(rel, item.name)) {
          try {
            const info = await stat(child)
            hits.push({
              full: child,
              isDir: info.isDirectory(),
              size: info.size,
              mtime: info.mtimeMs
            })
          } catch {
            // 读不到元数据的条目跳过。
          }
          if (hits.length >= limit) {
            capped = true
            return
          }
        }
        if (item.isDirectory() && level < depth) {
          await walk(root, child, level + 1)
        }
      }
    }
    for (const target of targets) {
      if (signal.aborted) return { success: false, result: '已取消。' }
      if (target.info.isDirectory()) {
        await walk(target.full, target.full, 1)
      } else {
        const name = target.full.split('/').pop() ?? target.full
        if (includeMatches(name, name)) {
          hits.push({
            full: target.full,
            isDir: false,
            size: target.info.size,
            mtime: target.info.mtimeMs
          })
        }
      }
    }
    hits.sort((a, b) => b.mtime - a.mtime || a.full.localeCompare(b.full))
    if (hits.length === 0) {
      const notes = [
        dirsVisited > 0 ? `扫描 ${dirsVisited} 个目录` : '',
        capped ? `达到上限` : ''
      ].filter(Boolean)
      return {
        success: true,
        result: `在 ${scope} 中查找「${includeGlob}」没有匹配${notes.length ? `（${notes.join('，')}）` : ''}。`
      }
    }
    const notes = [`扫描 ${dirsVisited} 个目录，命中 ${hits.length} 个`]
    if (capped) notes.push(`达到上限 ${limit}`)
    return {
      success: true,
      result: clampText(
        [
          `在 ${scope} 中查找「${includeGlob}」（${notes.join('，')}，按修改时间倒序）：`,
          ...hits.map(
            (hit) =>
              `${hit.isDir ? 'd' : '-'}  ${(hit.isDir ? '-' : formatDataSize(hit.size)).padStart(8, ' ')}  ${formatTime(
                new Date(hit.mtime)
              )}  ${hit.full}`
          )
        ].join('\n')
      )
    }
  }

  const needle = pattern.trim()
  if (!needle) {
    return { success: false, result: 'mode="search" 需要 pattern（正则表达式）。' }
  }
  const caseSensitive = args.caseSensitive === true
  let regex
  try {
    regex = new RegExp(needle, caseSensitive ? '' : 'i')
  } catch (error) {
    return {
      success: false,
      result: `pattern 不是有效的正则表达式（请用 JS 正则语法，多选一用 a|b）：${error instanceof Error ? error.message : String(error)}`
    }
  }
  const include = typeof args.include === 'string' ? args.include.trim() : ''
  const includeRe = include ? globToRegExp(include.replace(/\\/g, '/')) : null
  const includeHasSlash = include.includes('/') || include.includes('\\')
  const includeMatches = (rel, name) => {
    if (!includeRe) {
      return true
    }
    return includeRe.test(includeHasSlash ? rel : name)
  }
  const contextLines = clampNumber(args.contextLines, 0, 0, 3)
  const limit = clampNumber(args.limit, 50, 1, MAX_SEARCH_MATCHES)
  const depth = clampNumber(args.depth, 4, 1, MAX_SEARCH_DEPTH)

  const files = []
  let scanCapped = false
  for (const target of targets) {
    if (signal.aborted) return { success: false, result: '已取消。' }
    if (target.info.isFile()) {
      files.push({ full: target.full, label: target.full })
      continue
    }
    const root = target.full
    const walk = async (dir, level) => {
      if (signal.aborted) {
        return
      }
      if (files.length >= MAX_SCAN_FILES) {
        scanCapped = true
        return
      }
      let items
      try {
        items = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      items.sort((a, b) => a.name.localeCompare(b.name))
      for (const item of items) {
        if (signal.aborted) {
          return
        }
        if (files.length >= MAX_SCAN_FILES) {
          scanCapped = true
          return
        }
        const child = joinSlash(dir, item.name)
        const rel = child.slice(root.length + 1)
        if (item.isDirectory()) {
          if (item.name === '.git' || item.name === 'node_modules') {
            continue
          }
          if (level < depth) {
            await walk(child, level + 1)
          }
        } else if (item.isFile() && includeMatches(rel, item.name)) {
          files.push({ full: child, label: child })
        }
      }
    }
    await walk(root, 1)
  }

  const out = []
  let matched = 0
  let scanned = 0
  let skippedFiles = 0
  let cappedByMatches = false
  for (const file of files) {
    if (signal.aborted) {
      return { success: false, result: '已取消。' }
    }
    if (matched >= limit) {
      cappedByMatches = true
      break
    }
    let fileInfo
    try {
      fileInfo = await stat(file.full)
    } catch {
      continue
    }
    if (!fileInfo.isFile() || fileInfo.size > MAX_FILE_BYTES) {
      skippedFiles++
      continue
    }
    let content
    try {
      content = await readTextFile(file.full)
    } catch {
      skippedFiles++
      continue
    }
    if (!content.ok) {
      skippedFiles++
      continue
    }
    scanned++
    const lines = content.lines
    const hits = []
    for (let i = 0; i < lines.length; i++) {
      if (regex.test(lines[i])) {
        hits.push(i)
        if (matched + hits.length >= limit) {
          cappedByMatches = true
          break
        }
      }
    }
    if (hits.length === 0) {
      continue
    }
    const shown = new Map()
    for (const idx of hits) {
      for (
        let j = Math.max(0, idx - contextLines);
        j <= Math.min(lines.length - 1, idx + contextLines);
        j++
      ) {
        if (!shown.has(j)) {
          shown.set(j, false)
        }
      }
      shown.set(idx, true)
    }
    for (const idx of [...shown.keys()].sort((a, b) => a - b)) {
      out.push(
        `${file.label}:${idx + 1}${shown.get(idx) ? ':' : '-'} ${truncateArg(lines[idx], 500)}`
      )
    }
    matched += hits.length
  }

  if (matched === 0) {
    const notes = [
      skippedFiles > 0 ? `跳过 ${skippedFiles} 个不可读/过大/二进制文件` : '',
      scanCapped ? `文件数达到上限 ${MAX_SCAN_FILES}` : ''
    ].filter(Boolean)
    return {
      success: true,
      result: `在 ${scope} 中搜索「${needle}」没有匹配（扫描 ${scanned} 个文件${notes.length ? `，${notes.join('，')}` : ''}）。`
    }
  }
  const notes = []
  if (cappedByMatches) {
    notes.push(`命中达到上限 ${limit}，已截断`)
  }
  if (scanCapped) {
    notes.push(`文件数达到上限 ${MAX_SCAN_FILES}，可能未扫描完`)
  }
  const header = `在 ${scope} 中搜索「${needle}」（扫描 ${scanned} 个文件，命中 ${matched} 处${notes.length ? `，${notes.join('，')}` : ''}）：`
  return { success: true, result: clampText([header, ...out].join('\n')) }
}

async function isDirectoryPath(path) {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** Deep9999 桌面端各平台默认 userData 目录候选。 */
function appDataCandidates() {
  const home = homedir()
  let base = ''
  if (process.platform === 'win32') {
    base = process.env.APPDATA || join(home, 'AppData', 'Roaming')
  } else if (process.platform === 'darwin') {
    base = join(home, 'Library', 'Application Support')
  } else {
    base = process.env.XDG_CONFIG_HOME || join(home, '.config')
  }
  const names = ['Deep9999', 'deep9999-desktop', 'deep9999']
  return names.map((name) => join(base, name))
}

/** 列出应用/项目日志与状态文件，省去用 shell 猜日志放哪。 */
async function probeApp(signal, projectRoot) {
  if (signal.aborted) {
    throw new Error('aborted')
  }
  const roots = []
  for (const candidate of appDataCandidates()) {
    if (await isDirectoryPath(candidate)) {
      roots.push({ label: 'Deep9999 应用数据目录', root: toSlashPath(candidate) })
    }
  }
  if (projectRoot) {
    const skillState = join(projectRoot, '.deep9999-skill')
    if (await isDirectoryPath(skillState)) {
      roots.push({ label: 'D9Coder 项目状态目录', root: toSlashPath(skillState) })
    }
  }
  const skillHome = process.env.D9CODER_HOME || join(homedir(), '.d9coder')
  if (await isDirectoryPath(skillHome)) {
    roots.push({ label: 'D9Coder 本机授权目录', root: toSlashPath(skillHome) })
  }
  if (roots.length === 0) {
    return [
      `未找到应用数据目录（Deep9999 候选：${appDataCandidates().map(toSlashPath).join('、')}）。`,
      '读取日志尾部用 action="log" path=...；查看文件/目录用 action="file"。'
    ].join('\n')
  }
  const candidates = []
  const scanDir = async (dir, depth) => {
    let items
    try {
      items = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const item of items) {
      if (signal.aborted) return
      const full = joinSlash(dir, item.name)
      if (item.isDirectory()) {
        if (item.name === 'logs' && depth > 0) {
          await scanDir(full, depth - 1)
        }
        continue
      }
      if (
        !/\.(log|jsonl)$/i.test(item.name) &&
        !/-task\.json$/i.test(item.name) &&
        !/-pending\.json$/i.test(item.name)
      ) {
        continue
      }
      try {
        const info = await stat(full)
        candidates.push({
          full,
          size: info.size,
          mtime: info.mtimeMs
        })
      } catch {
        // 跳过读不到元数据的文件。
      }
    }
  }
  for (const entry of roots) {
    await scanDir(entry.root, 1)
  }
  candidates.sort((a, b) => b.mtime - a.mtime)
  const lines = roots.map((entry) => `应用数据目录：${entry.root}（${entry.label}）`)
  if (candidates.length === 0) {
    lines.push('没有找到 .log / .jsonl / *-task.json / *-pending.json 文件。')
  } else {
    lines.push(`最近日志与状态文件（${candidates.length} 个，按修改时间倒序）：`)
    for (const item of candidates.slice(0, 30)) {
      lines.push(
        `- ${item.full}  ${formatDataSize(item.size)}  修改 ${formatTime(new Date(item.mtime))}`
      )
    }
  }
  lines.push('读取日志尾部用 action="log" path=上面的路径；查看 JSON/目录用 action="file"。')
  return lines.join('\n')
}

async function appendLogTail(result, logPath, args, signal, projectRoot) {
  const tail = await probeLog(
    { path: logPath, lines: args.lines, pattern: args.pattern },
    signal,
    projectRoot
  )
  return tail.success
    ? `${result}\n--- 日志尾部 ---\n${tail.result}`
    : `${result}\n日志读取失败：${tail.result}`
}

/** 等待进程退出（pid）或文件大小推进（path），单次最长 180 秒，用于阻塞等待而不反复轮询。 */
async function probeWait(args, signal, projectRoot) {
  const rawPid = args.pid
  const pid =
    typeof rawPid === 'number'
      ? rawPid
      : typeof rawPid === 'string' && rawPid.trim()
        ? Number(rawPid.trim())
        : undefined
  const rawPath = typeof args.path === 'string' ? args.path.trim() : ''
  if (pid !== undefined && rawPath) {
    return { success: false, result: 'pid 与 path 只能二选一：按进程退出用 pid，按文件进度用 path。' }
  }
  if (pid === undefined && !rawPath) {
    return { success: false, result: 'action="wait" 需要 pid（等待进程退出）或 path（等待文件增长）。' }
  }
  if (pid !== undefined && (!Number.isInteger(pid) || pid <= 0)) {
    return { success: false, result: 'pid 需为正整数。' }
  }
  const waitSec = clampNumber(args.waitSec, 30, 1, MAX_WAIT_SEC)
  const logPath = typeof args.logPath === 'string' ? args.logPath.trim() : ''
  const deadline = Date.now() + waitSec * 1000

  if (pid !== undefined) {
    const started = Date.now()
    const finish = async (result) => {
      const withLog = logPath
        ? await appendLogTail(result, logPath, args, signal, projectRoot)
        : result
      return { success: true, result: clampText(withLog) }
    }
    if (!isProcessAlive(pid)) {
      return finish(`进程 ${pid} 已不存在（已退出）。`)
    }
    while (Date.now() < deadline) {
      await sleep(Math.min(WAIT_POLL_MS, Math.max(0, deadline - Date.now())), signal)
      if (signal.aborted) {
        return { success: false, result: '已取消。' }
      }
      if (!isProcessAlive(pid)) {
        const elapsed = ((Date.now() - started) / 1000).toFixed(1)
        return finish(`进程 ${pid} 已退出（等待 ${elapsed} 秒）。`)
      }
    }
    return finish(`等待 ${waitSec} 秒后进程 ${pid} 仍在运行。`)
  }

  const full = resolveProbePath(rawPath, projectRoot)
  const rawUntil = args.untilBytes
  const untilBytes =
    typeof rawUntil === 'number'
      ? rawUntil
      : typeof rawUntil === 'string' && rawUntil.trim()
        ? Number(rawUntil.trim())
        : undefined
  if (untilBytes !== undefined && (!Number.isFinite(untilBytes) || untilBytes <= 0)) {
    return { success: false, result: 'untilBytes 需为正数（目标字节数）。' }
  }
  const readSize = async () => {
    try {
      const info = await stat(full)
      return info.isFile() ? { exists: true, size: info.size } : { exists: false, size: 0 }
    } catch {
      return { exists: false, size: 0 }
    }
  }
  const started = Date.now()
  const initial = await readSize()
  let existsNow = initial.exists
  let current = initial.size
  let prevSize = initial.size
  let prevTime = started
  let lastGrowth = started
  let lastWindowSpeed = 0
  let reached = false
  while (Date.now() < deadline) {
    await sleep(Math.min(WAIT_POLL_MS, Math.max(0, deadline - Date.now())), signal)
    if (signal.aborted) {
      return { success: false, result: '已取消。' }
    }
    const now = Date.now()
    const next = await readSize()
    existsNow = next.exists
    current = next.size
    if (current > prevSize) {
      lastGrowth = now
    }
    if (current !== prevSize) {
      lastWindowSpeed = current > prevSize ? ((current - prevSize) * 1000) / Math.max(1, now - prevTime) : 0
      prevSize = current
      prevTime = now
    }
    if (untilBytes !== undefined && next.exists && current >= untilBytes) {
      reached = true
      break
    }
  }
  const elapsed = Math.max(1, Date.now() - started) / 1000
  const delta = current - initial.size
  const stalledSec = Math.floor((Date.now() - lastGrowth) / 1000)
  const lines = [
    `等待 ${elapsed.toFixed(1)} 秒：${full}`,
    `大小：${initial.size} → ${current} 字节（${delta >= 0 ? '+' : ''}${delta}）`
  ]
  if (untilBytes !== undefined) {
    lines.push(`目标：${untilBytes} 字节（${reached ? '已达到，提前结束等待' : '未达到'}）`)
  }
  if (delta > 0) {
    lines.push(
      `速度：平均 ${formatSpeed(delta / elapsed)}${
        lastWindowSpeed > 0 ? ` · 最近 1 秒 ${formatSpeed(lastWindowSpeed)}` : ''
      }`
    )
  }
  if (!existsNow) {
    lines.push('状态：文件不存在（等待期间未创建）')
  } else if (reached) {
    lines.push('状态：已达到目标大小')
  } else if (delta > 0) {
    lines.push(`状态：${stalledSec > 1 ? `已停止增长约 ${stalledSec} 秒` : '仍在增长'}`)
  } else if (current === 0) {
    lines.push('状态：文件为空，没有增长')
  } else {
    lines.push('状态：大小无变化')
  }
  const withLog = logPath
    ? await appendLogTail(lines.join('\n'), logPath, args, signal, projectRoot)
    : lines.join('\n')
  return { success: true, result: clampText(withLog) }
}

/** 运维探测工具 ops_probe：只读采集系统事实，不执行安装或修改操作。 */
export async function runOpsProbe(args, signal, projectRoot = null) {
  if (signal.aborted) {
    return { success: false, result: '已取消。' }
  }
  const outcome = await runOpsProbeAction(args, signal, projectRoot)
  const maxChars = clampNumber(args.maxChars, MAX_RESULT_CHARS, 200, MAX_RESULT_CHARS)
  if (!outcome || typeof outcome.result !== 'string' || outcome.result.length <= maxChars) {
    return outcome
  }
  return { ...outcome, result: clampText(outcome.result, maxChars) }
}

async function runOpsProbeAction(args, signal, projectRoot) {
  const action = typeof args.action === 'string' ? args.action.trim() : ''
  try {
    switch (action) {
      case 'system':
        return { success: true, result: await probeSystem(signal) }
      case 'process': {
        const pattern = typeof args.pattern === 'string' ? args.pattern.trim() : ''
        const limit = clampNumber(args.limit, 20, 1, 50)
        return { success: true, result: await probeProcess(pattern, limit, signal) }
      }
      case 'port': {
        const rawPort =
          typeof args.port === 'number'
            ? args.port
            : typeof args.port === 'string' && args.port.trim()
              ? Number(args.port.trim())
              : undefined
        if (rawPort !== undefined && (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535)) {
          return { success: false, result: 'port 需为 1~65535 的整数。' }
        }
        return { success: true, result: await probePort(rawPort, signal) }
      }
      case 'http':
        return await probeHttp(args, signal)
      case 'log':
        return await probeLog(args, signal, projectRoot)
      case 'file':
        return await probeFile(args, signal, projectRoot)
      case 'app':
        return { success: true, result: await probeApp(signal, projectRoot) }
      case 'wait':
        return await probeWait(args, signal, projectRoot)
      default:
        return {
          success: false,
          result: `未知 action：${action || '（空）'}；可用 action 为 system、process、port、http、log、file、app、wait。`
        }
    }
  } catch (error) {
    if (signal.aborted) {
      return { success: false, result: '已取消。' }
    }
    return {
      success: false,
      result: `探测失败：${error instanceof Error ? error.message : String(error)}`
    }
  }
}

const NUMERIC_KEYS = new Set([
  'limit',
  'port',
  'timeoutSec',
  'maxBytes',
  'maxChars',
  'lines',
  'startLine',
  'endLine',
  'depth',
  'contextLines',
  'pid',
  'untilBytes',
  'waitSec'
])
const BOOLEAN_KEYS = new Set(['includeBody', 'caseSensitive', 'verify'])
const ARRAY_KEYS = new Set(['urls', 'paths'])
const STRING_KEYS = new Set([
  'action',
  'mode',
  'pattern',
  'url',
  'bodyPattern',
  'path',
  'sort',
  'include',
  'logPath'
])
const KNOWN_KEYS = new Set([...STRING_KEYS, ...NUMERIC_KEYS, ...BOOLEAN_KEYS, ...ARRAY_KEYS])

function normalizeBoolean(value) {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (['1', 'true', 'on', 'yes'].includes(text)) return true
    if (['0', 'false', 'off', 'no'].includes(text)) return false
  }
  return value
}

function normalizeNumber(value) {
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const text = value.trim()
    if (text && Number.isFinite(Number(text))) return Number(text)
  }
  return value
}

function normalizeArray(value) {
  const list = []
  const push = (item) => {
    if (typeof item !== 'string') return
    const text = item.trim()
    if (text) list.push(text)
  }
  const consume = (input) => {
    if (Array.isArray(input)) {
      for (const item of input) consume(item)
      return
    }
    if (typeof input !== 'string') return
    const text = input.trim()
    if (!text) return
    if (text.startsWith('[')) {
      try {
        const parsed = JSON.parse(text)
        if (Array.isArray(parsed)) {
          for (const item of parsed) push(item)
          return
        }
      } catch {
        // 不是 JSON 数组时按逗号分隔
      }
    }
    for (const part of text.split(/[,，\n]/)) push(part)
  }
  consume(value)
  return list
}

export function normalizeOpsProbeArgs(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const key of KNOWN_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue
    let value = raw[key]
    if (value === undefined) continue
    if (ARRAY_KEYS.has(key)) value = normalizeArray(value)
    else if (NUMERIC_KEYS.has(key)) value = normalizeNumber(value)
    else if (BOOLEAN_KEYS.has(key)) value = normalizeBoolean(value)
    else if (STRING_KEYS.has(key)) {
      if (value === true || value === false) value = ''
      else if (typeof value !== 'string') value = String(value)
    }
    out[key] = value
  }
  return out
}

function parseJsonArgs(text) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(`--args JSON 解析失败：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('--args 需要 JSON 对象，例如 {"action":"system"}')
  }
  return parsed
}

export function buildOpsProbeArgs(options = {}, positional = []) {
  const merged = {}
  if (options.args !== undefined) {
    if (typeof options.args !== 'string' || !options.args.trim()) {
      throw new Error('--args 需要 JSON 对象字符串，例如 \'{"action":"system"}\'')
    }
    Object.assign(merged, parseJsonArgs(options.args))
  }
  if (positional.length > 0) {
    const first = String(positional[0] ?? '').trim()
    if (first.startsWith('{')) {
      Object.assign(merged, parseJsonArgs(first))
    } else if (first && options.action === undefined && merged.action === undefined) {
      merged.action = first
    }
  }
  const flagArgs = {}
  for (const key of KNOWN_KEYS) {
    if (Object.prototype.hasOwnProperty.call(options, key)) {
      flagArgs[key] = options[key]
    }
  }
  return normalizeOpsProbeArgs({ ...merged, ...flagArgs })
}

/** CLI 入口：把命令参数转成 ops_probe 参数并执行，返回输出与退出码。 */
export async function runOpsProbeCommand(projectRoot, options = {}, positional = []) {
  const args = buildOpsProbeArgs(options, positional)
  const controller = new AbortController()
  const handlers = []
  for (const signalName of ['SIGINT', 'SIGTERM']) {
    const handler = () => controller.abort()
    process.once(signalName, handler)
    handlers.push([signalName, handler])
  }
  try {
    const outcome = await runOpsProbe(args, controller.signal, projectRoot ?? null)
    return {
      output: outcome.result,
      success: outcome.success,
      exitCode: outcome.success ? 0 : 1
    }
  } finally {
    for (const [signalName, handler] of handlers) {
      process.removeListener(signalName, handler)
    }
  }
}
