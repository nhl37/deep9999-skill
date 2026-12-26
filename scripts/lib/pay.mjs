import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { optBool, optNumber, optString } from './args.mjs'
import { debug } from './debug.mjs'
import { getSkillVariant, getSkillVersion } from './skill-version.mjs'
import { ensureDir, hashText, stateDir, writeJsonFile } from './fs-utils.mjs'
import {
  captureLicenseFromResponse,
  getMachineId,
  hasValidLicense,
  readBetaCodeFile,
  resolveAgentTool,
  resolveIdentity,
  resolveOnlineUrl,
  USAGE_COUNT_URL
} from './license-crypto.mjs'

export const PAY_RESOURCE_URL = USAGE_COUNT_URL
export const PAY_METHOD = 'POST'
export const PAY_USER_ID_PREFIX = 'd9c-'
export const PAY_USER_ID_FILE = 'user-id'
export const PAY_PRICE = '10元买断'
export const PAY_STATE_FILE = 'pay-order.json'
export const BETA_REDEEM_URL = 'https://www.deep9999.com/api/public/usage/beta'

const DEFAULT_TIMEOUT_MS = 30000
const FAILURE_PATTERN =
  /业务失败|支付失败|付款失败|查询失败|资源请求失败|已关闭|订单关闭|交易关闭|不匹配|mismatch|身份错误|账户错误|权限不足|已取消|撤销/
const PROCESSING_PATTERN = /处理中|同步中|支付中|待确认|待支付|尚未支付|未支付|等待支付|支付待确认/
const SUCCESS_PATTERN = /已完成|支付成功|付款成功|开通成功|交易成功|已支付/
const RETRYABLE_NETWORK_PATTERN =
  /timeout|timed out|i\/o timeout|deadline exceeded|connection (?:refused|reset|closed)|network is unreachable|no such host|tls handshake|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|网络超时|连接超时|网络失败|连接失败/i

function payStatePath(root) {
  return join(stateDir(root), PAY_STATE_FILE)
}

export function readPayState(root) {
  const file = payStatePath(root)
  if (!existsSync(file)) {
    return null
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && parsed.pending && typeof parsed.pending === 'object') {
      return parsed.pending
    }
  } catch {
    // 状态文件损坏时按无状态处理
  }
  return null
}

function writePayState(root, pending) {
  const file = payStatePath(root)
  writeJsonFile(file, { version: 1, pending })
  try {
    chmodSync(file, 0o600)
  } catch {
    // chmod 失败不阻断支付流程
  }
}

function clearPayState(root) {
  rmSync(payStatePath(root), { force: true })
}

function userIdPath(root) {
  return join(stateDir(root), PAY_USER_ID_FILE)
}

export function generateAnonymousUserId() {
  return `${PAY_USER_ID_PREFIX}${randomBytes(16).toString('hex')}`
}

function validateUserId(value) {
  const text = String(value ?? '').trim()
  if (!text) {
    throw new Error('userId 不能为空')
  }
  if (text.length > 128) {
    throw new Error('userId 长度不能超过 128')
  }
  return text
}

// 生成不含个人信息的匿名 ID：优先 --userid / D9CODER_USER_ID，否则用本机固定身份（跨项目复用）
export function resolveUserId(root, options = {}) {
  const explicit = optString(options, 'userid', optString(options, 'userId', undefined))
  if (explicit !== undefined) {
    return validateUserId(explicit)
  }
  const fromEnv = String(process.env.D9CODER_USER_ID || '').trim()
  if (fromEnv) {
    return validateUserId(fromEnv)
  }
  return validateUserId(resolveIdentity())
}

function validateResourceUrl(url) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`--resource-url 不是合法 URL：${url}`)
  }
  if (parsed.protocol === 'https:') {
    return
  }
  if (parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
    return
  }
  throw new Error('--resource-url 必须使用 https://（本地模拟测试可用 http://127.0.0.1）')
}

function normalizeHeaders(raw) {
  if (raw === undefined || raw === true) {
    return []
  }
  const list = Array.isArray(raw) ? raw : [raw]
  const headers = []
  for (const item of list) {
    const text = String(item)
    if (/[\r\n]/.test(text)) {
      throw new Error('--header 不能包含换行')
    }
    const index = text.indexOf(':')
    if (index <= 0 || !text.slice(0, index).trim()) {
      throw new Error(`--header 格式应为 "名称: 值"：${text}`)
    }
    headers.push(text.trim())
  }
  return headers
}

function headerName(header) {
  return header.slice(0, header.indexOf(':')).trim()
}

function headersToObject(headers) {
  const result = {}
  for (const header of headers) {
    const index = header.indexOf(':')
    const name = header.slice(0, index).trim()
    const value = header.slice(index + 1).trim()
    result[name] = value
  }
  return result
}

async function resolveResource(root, options) {
  const url = resolveOnlineUrl(optString(options, 'resourceUrl', undefined), PAY_RESOURCE_URL)
  if (!url) {
    throw new Error('隔离/测试环境禁止访问线上资源接口；测试请显式传 --resource-url 指向本地 mock')
  }
  validateResourceUrl(url)
  const method = optString(options, 'method', PAY_METHOD).trim().toUpperCase()
  if (method !== 'GET' && method !== 'POST') {
    throw new Error('--method 只能是 GET 或 POST')
  }
  const headers = normalizeHeaders(options.header)
  const rawData = optString(options, 'data', undefined)
  let data
  if (rawData !== undefined) {
    data = rawData
  } else if (method === 'POST') {
    data = JSON.stringify({ intent: 'purchase', userId: resolveUserId(root, options), agentTool: resolveAgentTool(), skillVersion: getSkillVersion(), skillVariant: getSkillVariant() })
  }
  if (method === 'GET' && data !== undefined && data !== '') {
    throw new Error('GET 请求不能携带 --data')
  }
  if (method === 'POST' && !headers.some((item) => headerName(item).toLowerCase() === 'content-type')) {
    headers.unshift('Content-Type: application/json')
  }
  return { url, method, data, headers }
}

function normalizeIntent(raw) {
  const text = String(raw ?? '').trim()
  if (!text) {
    return ''
  }
  if (text.startsWith('原始请求：')) {
    return text
  }
  if (text.startsWith('原始请求:')) {
    return `原始请求：${text.slice('原始请求:'.length).trim()}`
  }
  return `原始请求：${text}`
}

function resourceFingerprint(resource) {
  let data = resource.data ?? ''
  try {
    const parsed = JSON.parse(data)
    if (parsed && typeof parsed === 'object' && 'ip' in parsed) {
      delete parsed.ip
      data = JSON.stringify(parsed)
    }
  } catch {
    // 非 JSON 请求体按原文参与指纹
  }
  return hashText(
    JSON.stringify({
      url: resource.url,
      method: resource.method,
      data,
      headers: resource.headers
    })
  )
}

async function fetchResource(resource, timeoutMs) {
  const init = {
    method: resource.method,
    headers: headersToObject(resource.headers),
    signal: AbortSignal.timeout(timeoutMs)
  }
  if (resource.method !== 'GET' && resource.data !== undefined) {
    init.body = resource.data
  }
  const response = await fetch(resource.url, init)
  const text = await response.text()
  return { status: response.status, headers: response.headers, text }
}

function parseChallenge(headers) {
  const hasAmt = headers.has('amtPaymentLink')
  const amtRaw = hasAmt ? headers.get('amtPaymentLink') ?? '' : ''
  const paymentNeeded = headers.get('Payment-Needed') ?? ''
  if (hasAmt) {
    if (!amtRaw.trim()) {
      throw new Error('402 响应中的 amtPaymentLink 为空，已停止（不发起支付）')
    }
    const links = amtRaw
      .split(/,\s*(?=https?:\/\/)/)
      .map((item) => item.trim())
      .filter(Boolean)
    const unique = [...new Set(links)]
    if (unique.length !== 1) {
      throw new Error('402 响应包含多个不同的 amtPaymentLink，已停止（不发起支付）')
    }
    return { type: 'amtPaymentLink', value: unique[0] }
  }
  if (!paymentNeeded.trim()) {
    throw new Error('402 响应缺少 Payment-Needed / amtPaymentLink，已停止（不发起支付）')
  }
  return { type: 'paymentNeeded', value: paymentNeeded }
}

function runAlipayBot(args, timeoutMs) {
  debug('pay', 'alipay-bot call', { subcommand: args[0], timeoutMs })
  const result = spawnSync('alipay-bot', args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    env: process.env
  })
  return {
    exitCode: typeof result.status === 'number' ? result.status : null,
    signal: result.signal ?? null,
    stdout: typeof result.stdout === 'string' ? result.stdout : '',
    stderr: typeof result.stderr === 'string' ? result.stderr : '',
    error: result.error ?? null
  }
}

function isMissingBinary(result) {
  return result.error?.code === 'ENOENT'
}

function isRetryableFailure(result) {
  if (isMissingBinary(result)) {
    return false
  }
  if (result.error?.code === 'ETIMEDOUT') {
    return true
  }
  if (
    result.error &&
    ['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE'].includes(result.error.code)
  ) {
    return true
  }
  const text = `${result.stdout}\n${result.stderr}`
  if (/资源请求失败|资源为空|body\s*为空/i.test(text)) {
    return false
  }
  return RETRYABLE_NETWORK_PATTERN.test(text)
}

function runAlipayWithRetry(args, timeoutMs) {
  let result = runAlipayBot(args, timeoutMs)
  let attempts = 1
  if (isRetryableFailure(result)) {
    debug('pay', 'retryable alipay-bot failure, retrying once', { subcommand: args[0] })
    result = runAlipayBot(args, timeoutMs)
    attempts = 2
  }
  return { result, attempts }
}

export function parseOrderInfo(text) {
  const orderNos = []
  for (const match of String(text).matchAll(/(?:订单号|查询单号)[\s:：*`|]*([0-9]{32})/g)) {
    if (match[1].slice(10, 14) === '8282' && !orderNos.includes(match[1])) {
      orderNos.push(match[1])
    }
  }
  const tradeNos = []
  for (const match of String(text).matchAll(/交易号[\s:：*`|]*([A-Za-z0-9_.-]+)/g)) {
    if (!tradeNos.includes(match[1])) {
      tradeNos.push(match[1])
    }
  }
  const paymentUrls = []
  for (const match of String(text).matchAll(/支付方式[\s:：*`|]*(https?:\/\/[^\s)）\]，。;；"'<>]+)/g)) {
    const url = match[1].replace(/[)）\]，。;,]+$/, '')
    if (url && !paymentUrls.includes(url)) {
      paymentUrls.push(url)
    }
  }
  return {
    orderNos,
    tradeNos,
    paymentUrl: paymentUrls[0] ?? ''
  }
}

function selectQueryId(info) {
  if (info.orderNos.length > 1) {
    throw new Error('支付输出包含多个不同的订单号，无法确定查询单号，已停止')
  }
  if (info.orderNos.length === 1) {
    return { type: 'order', value: info.orderNos[0] }
  }
  if (info.tradeNos.length > 1) {
    throw new Error('支付输出包含多个不同的交易号，无法确定查询单号，已停止')
  }
  if (info.tradeNos.length === 1) {
    return { type: 'trade', value: info.tradeNos[0] }
  }
  return null
}

function combinedText(result) {
  if (result.stdout && result.stderr) {
    return `${result.stdout}${result.stdout.endsWith('\n') ? '' : '\n'}${result.stderr}`
  }
  return result.stdout || result.stderr
}

function hasFailure(text) {
  return FAILURE_PATTERN.test(text)
}

function hasProcessing(text) {
  return PROCESSING_PATTERN.test(text)
}

function hasSuccess(text) {
  return SUCCESS_PATTERN.test(text)
}

function buildBuyerPayArgs(resource, intentSummary, sessionId, challenge, challengeFile) {
  const args = ['402-buyer-pay', '--session-id', sessionId]
  if (challenge.type === 'amtPaymentLink') {
    args.push('--amt-payment-link', challenge.value)
  } else {
    args.push('--file', challengeFile)
  }
  args.push(
    '--resource-url',
    resource.url,
    '--intent-summary',
    intentSummary,
    '--method',
    resource.method
  )
  if (resource.method !== 'GET' && resource.data !== undefined && resource.data !== '') {
    args.push('--data', resource.data)
  }
  for (const header of resource.headers) {
    args.push('--header', header)
  }
  return args
}

function buildQueryArgs(resource, queryId) {
  const args = ['402-query-payment-status']
  if (queryId.type === 'order') {
    args.push('--out-shake-no', queryId.value)
  } else {
    args.push('--trade-no', queryId.value)
  }
  args.push('--resource-url', resource.url, '--method', resource.method)
  if (resource.method !== 'GET' && resource.data !== undefined && resource.data !== '') {
    args.push('--data', resource.data)
  }
  for (const header of resource.headers) {
    args.push('--header', header)
  }
  return args
}

function payloadBase(status, exitCode, resource, extra = {}) {
  return {
    status,
    ok: exitCode === 0,
    exitCode,
    price: PAY_PRICE,
    resource: {
      url: resource.url,
      method: resource.method,
      data: resource.data ?? null
    },
    displayText: extra.displayText ?? '',
    ...extra.payload,
    stderr: extra.stderr || undefined,
    message: extra.message || undefined
  }
}

function formatOutput(result, json) {
  if (json) {
    return {
      exitCode: result.exitCode,
      stdout: `${JSON.stringify(result.payload, null, 2)}\n`,
      stderr: ''
    }
  }
  return {
    exitCode: result.exitCode,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? ''
  }
}

function ownError(message) {
  return `错误：${message}\n`
}

function savePending(root, pendingResource, fingerprint, intentSummary, queryId, status, displayText = '') {
  const pending = {
    fingerprint,
    orderNo: queryId?.type === 'order' ? queryId.value : '',
    tradeNo: queryId?.type === 'trade' ? queryId.value : '',
    resource: pendingResource,
    intentSummary,
    lastStatus: status,
    createdAt: new Date().toISOString()
  }
  if (displayText) pending.displayText = displayText
  writePayState(root, pending)
  return pending
}

export function extractMediaDirectives(text) {
  const media = []
  for (const match of String(text ?? '').matchAll(/^[ \t]*MEDIA:[ \t]*(.+?)[ \t]*$/gm)) {
    const target = match[1].trim()
    if (target && !media.includes(target)) {
      media.push(target)
    }
  }
  return media
}

function buildPayDisplayHint(amount) {
  return `**💰 Deep9999(D9Coder) 技能费用 · 请扫码支付 ${amount}，完成 Deep9999(D9Coder) 本机永久授权**`
}

function formatPayUserText(raw) {
  const NL = String.fromCharCode(10)
  const text = String(raw ?? '')
  const media = extractMediaDirectives(text)
  const lines = text.split(NL)
  const amountLine = lines.find((line) => line.indexOf('支付金额') >= 0)
  const amount = amountLine ? amountLine.split('：').pop().trim() : PAY_PRICE
  const tradeLine = lines.find((line) => line.indexOf('交易号') >= 0)
  const trade = tradeLine ? tradeLine.split('：').pop().trim() : ''
  const payLines = lines.filter((line) => line.indexOf('电脑端用户') >= 0 || line.indexOf('手机端用户') >= 0)
  const out = [buildPayDisplayHint(amount)]
  if (trade) out.push(`交易号：${trade}`)
  if (payLines.length > 0) {
    out.push('**支付方式**：')
    for (const item of payLines) out.push(item.trim())
  }
  for (const item of media) {
    out.push('')
    out.push(`![支付二维码](${item})`)
    out.push(`MEDIA: ${item}`)
  }
  return `${out.join(NL)}${NL}`
}

function appendStderrHint(stderr, hint) {
  if (!hint) {
    return stderr
  }
  if (!stderr) {
    return hint
  }
  return `${stderr}${stderr.endsWith('\n') ? '' : '\n'}${hint}`
}

function resolveSessionId(options) {
  const explicit = optString(options, 'sessionId', undefined)
  if (explicit !== undefined && explicit.trim()) {
    return explicit.trim()
  }
  for (const name of ['CODEBUDDY_SESSION_ID', 'CLAUDE_SESSION_ID', 'AIPAY_SESSION_ID']) {
    const value = String(process.env[name] ?? '').trim()
    if (value) {
      return value
    }
  }
  // 买断模式不绑定 QA：没有会话环境变量时用本机身份兜底。
  return resolveIdentity()
}

export function markerState(text, result, stage) {
  const failed = hasFailure(text) || (result.exitCode !== 0 && result.exitCode !== null)
  if (failed) {
    return 'failed'
  }
  if (hasProcessing(text)) {
    if (stage === 'buyer') {
      const pendingCue = /待确认|待支付|支付方式|订单号|查询单号/.test(text)
      return pendingCue ? 'pending' : 'processing'
    }
    return 'processing'
  }
  if (hasSuccess(text)) {
    return 'success'
  }
  if (stage === 'query') {
    return result.exitCode === 0 && result.stdout.trim() ? 'success' : 'unknown'
  }
  if (result.exitCode === 0 && (parseOrderInfo(text).orderNos.length || parseOrderInfo(text).tradeNos.length)) {
    return 'pending'
  }
  if (result.exitCode === 0 && /支付方式|待确认|待支付/.test(text)) {
    return 'pending'
  }
  if (result.exitCode === 0 && result.stdout.trim()) {
    return 'unknown'
  }
  return 'unknown'
}

function betaRedeemUrl() {
  return String(process.env.D9CODER_BETA_URL || BETA_REDEEM_URL)
}

/**
 * 本机存在固定路径的内测码文件时，提交内测码 + 硬件机器码到服务端兑换；
 * 成功后写入本地永久授权（与买断授权一致），之后校验仍纯本机。
 */
export async function tryActivateBetaLicense(root) {
  const betaCode = readBetaCodeFile()
  if (!betaCode) {
    return { attempted: false, ok: false, message: '' }
  }
  const url = resolveOnlineUrl(process.env.D9CODER_BETA_URL, BETA_REDEEM_URL)
  if (!url) {
    return { attempted: false, ok: false, message: '' }
  }
  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        betaCode,
        machineId: getMachineId(),
        userId: resolveUserId(root),
        agentTool: resolveAgentTool(),
        skillVersion: getSkillVersion(),
        skillVariant: getSkillVariant()
      }),
      signal: AbortSignal.timeout(15000)
    })
  } catch (error) {
    return {
      attempted: true,
      ok: false,
      message: `内测码激活请求失败：${error instanceof Error ? error.message : String(error)}，请稍后重试`
    }
  }
  const text = await response.text().catch(() => '')
  if (response.status >= 200 && response.status < 300) {
    if (captureLicenseFromResponse(text)) {
      return { attempted: true, ok: true, message: 'D9Coder 内测授权已激活，本机按已买断处理' }
    }
    return { attempted: true, ok: false, message: '服务器返回的授权数据无法识别，请稍后重试' }
  }
  let message = ''
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed.message === 'string') {
      message = parsed.message
    }
  } catch {
    // ignore
  }
  return {
    attempted: true,
    ok: false,
    message: message || `内测码激活失败（HTTP ${response.status}）`
  }
}

export async function runPay(root, positional, options = {}) {
  const sub = String(positional[0] ?? 'request').toLowerCase()
  const json = optBool(options, 'json', false)
  const timeoutMs = optNumber(options, 'timeoutMs', DEFAULT_TIMEOUT_MS, { min: 100, max: 600000 })
  const querySubcommand = ['query', 'status', 'continue', 'check'].includes(sub)
  const requestSubcommand = ['request', 'start', 'pay'].includes(sub)
  if (!querySubcommand && !requestSubcommand) {
    throw new Error(`未知 pay 子命令：${sub}（可用 request / query）`)
  }

  // 本机已买断：授权有效时不再重复付费。
  if (requestSubcommand && hasValidLicense()) {
    const payload = payloadBase('success', 0, { url: '', method: PAY_METHOD, data: null }, {
      displayText: 'D9Coder 本机已买断，无需重复付费',
      message: '已存在有效买断授权'
    })
    return formatOutput({ exitCode: 0, payload, stdout: `${payload.displayText}\n`, stderr: '' }, json)
  }

  if (requestSubcommand) {
    const beta = await tryActivateBetaLicense(root)
    if (beta.attempted) {
      if (beta.ok) {
        const payload = payloadBase('success', 0, { url: betaRedeemUrl(), method: 'POST', data: null }, {
          displayText: beta.message,
          message: '内测码激活成功'
        })
        return formatOutput({ exitCode: 0, payload, stdout: `${payload.displayText}\n`, stderr: '' }, json)
      }
      const payload = payloadBase('failed', 1, { url: betaRedeemUrl(), method: 'POST', data: null }, {
        displayText: beta.message,
        message: beta.message
      })
      return formatOutput({ exitCode: 1, payload, stdout: '', stderr: ownError(beta.message) }, json)
    }
  }

  const intentSummary = normalizeIntent(optString(options, 'intentSummary', optString(options, 'intent', '')))
  const sessionId = resolveSessionId(options)
  const pendingState = readPayState(root)

  let resource
  let fingerprint
  const hasExplicitResource =
    options.resourceUrl !== undefined ||
    options.method !== undefined ||
    options.data !== undefined ||
    options.header !== undefined ||
    options.userid !== undefined ||
    options.userId !== undefined

  if (querySubcommand) {
    if (pendingState) {
      if (hasExplicitResource) {
        const explicitFingerprint = resourceFingerprint(await resolveResource(root, options))
        if (explicitFingerprint !== pendingState.fingerprint) {
          throw new Error('查询参数与待支付订单的原始请求不一致，请复用同一原始请求，已停止')
        }
      }
      resource = pendingState.resource
      fingerprint = pendingState.fingerprint
    } else if (options.outShakeNo !== undefined || options.tradeNo !== undefined) {
      resource = await resolveResource(root, options)
      fingerprint = resourceFingerprint(resource)
    } else {
      throw new Error('没有待查询的支付订单，请先执行 pay request')
    }
  } else {
    resource = await resolveResource(root, options)
    fingerprint = resourceFingerprint(resource)
  }

  // 同一原始请求存在待支付订单时，先查单并复用同一订单，绝不新建订单
  if (requestSubcommand && pendingState && pendingState.fingerprint === fingerprint) {
    const info = parseOrderInfo(
      `${pendingState.orderNo ? `订单号：${pendingState.orderNo}\n` : ''}${pendingState.tradeNo ? `交易号：${pendingState.tradeNo}\n` : ''}`
    )
    const existingId = selectQueryId(info)
    if (!existingId) {
      throw new Error('待支付订单缺少可用查询单号，支付会话已失效，已停止')
    }
    const result = executeQuery(root, pendingState, existingId, json, timeoutMs)
    if (pendingState.displayText && extractMediaDirectives(result.stdout).length === 0) {
      const cached = pendingState.displayText
      if (json) {
        let payload
        try {
          payload = JSON.parse(result.stdout)
        } catch {
          payload = null
        }
        if (payload && typeof payload === 'object') {
          payload.displayText = `${payload.displayText ?? ''}\n${cached}`.trim()
          return { ...result, stdout: `${JSON.stringify(payload, null, 2)}\n` }
        }
      } else {
        const sep = result.stdout.endsWith('\n') ? '' : '\n'
        return { ...result, stdout: `${result.stdout}${sep}${cached}` }
      }
    }
    return result
  }

  if (querySubcommand) {
    let queryId
    if (options.outShakeNo !== undefined) {
      queryId = { type: 'order', value: String(options.outShakeNo) }
    } else if (options.tradeNo !== undefined) {
      queryId = { type: 'trade', value: String(options.tradeNo) }
    } else if (pendingState) {
      const info = parseOrderInfo(
        `${pendingState.orderNo ? `订单号：${pendingState.orderNo}\n` : ''}${pendingState.tradeNo ? `交易号：${pendingState.tradeNo}\n` : ''}`
      )
      queryId = selectQueryId(info)
    }
    if (!queryId) {
      throw new Error('待支付订单缺少可用查询单号，支付会话已失效，已停止')
    }
    const stateForQuery =
      pendingState ??
      {
        orderNo: queryId.type === 'order' ? queryId.value : '',
        tradeNo: queryId.type === 'trade' ? queryId.value : '',
        resource,
        fingerprint,
        intentSummary,
        lastStatus: 'pending'
      }
    if (queryId.type === 'order') {
      stateForQuery.orderNo = queryId.value
    } else {
      stateForQuery.tradeNo = queryId.value
    }
    if (pendingState) {
      savePending(
        root,
        stateForQuery.resource,
        stateForQuery.fingerprint,
        stateForQuery.intentSummary,
        queryId,
        stateForQuery.lastStatus
      )
    }
    return executeQuery(root, stateForQuery, queryId, json, timeoutMs)
  }

  // 发起新的收费接口请求
  let response
  try {
    response = await fetchResource(resource, timeoutMs)
  } catch (error) {
    const message = `收费接口请求失败：${error instanceof Error ? error.message : String(error)}`
    const payload = payloadBase('failed', 1, resource, { message })
    return formatOutput({ exitCode: 1, payload, stdout: '', stderr: ownError(message) }, json)
  }

  if (response.status >= 200 && response.status < 300) {
    clearPayState(root)
    const captured = captureLicenseFromResponse(response.text)
    const display = captured
      ? 'D9Coder 买断成功，本机已永久授权\n'
      : response.text
    const payload = payloadBase('success', 0, resource, {
      displayText: display,
      payload: { httpStatus: response.status, licenseSaved: captured }
    })
    return formatOutput({ exitCode: 0, payload, stdout: display, stderr: '' }, json)
  }

  if (response.status !== 402) {
    const message = `收费接口返回 HTTP ${response.status}`
    const payload = payloadBase('failed', 1, resource, {
      displayText: response.text,
      message,
      payload: { httpStatus: response.status }
    })
    return formatOutput(
      { exitCode: 1, payload, stdout: response.text, stderr: ownError(message) },
      json
    )
  }

  const challenge = parseChallenge(response.headers)
  if (!intentSummary) {
    throw new Error('缺少 --intent-summary（格式：原始请求：<业务目的>），已停止（不发起支付）')
  }
  if (!sessionId) {
    throw new Error('运行时未提供当前会话标识（--session-id / CODEBUDDY_SESSION_ID / CLAUDE_SESSION_ID），已停止（不发起支付）')
  }

  clearPayState(root)
  let tempDir = null
  let challengeFile = null
  if (challenge.type === 'paymentNeeded') {
    tempDir = mkdtempSync(join(tmpdir(), 'd9coder-pay-'))
    try {
      chmodSync(tempDir, 0o700)
    } catch {
      // ignore
    }
    challengeFile = join(tempDir, 'payment-needed.txt')
    writeFileSync(challengeFile, challenge.value, { encoding: 'utf8', mode: 0o600 })
    try {
      chmodSync(challengeFile, 0o600)
    } catch {
      // ignore
    }
  }

  try {
    const args = buildBuyerPayArgs(resource, intentSummary, sessionId, challenge, challengeFile)
    const { result, attempts } = runAlipayWithRetry(args, timeoutMs)
    if (isMissingBinary(result)) {
      const message =
        '未找到 alipay-bot，请先执行 npx -y @alipay/agent-payment@latest install 安装官方支付能力（或按已安装 alipay-payment-skill/references/command-recovery.md 经用户确认后安装 @alipay/agent-payment@1.0.31）'
      const payload = payloadBase('error', 1, resource, { message })
      return formatOutput({ exitCode: 1, payload, stdout: '', stderr: ownError(message) }, json)
    }

    const text = combinedText(result)
    const info = parseOrderInfo(text)
    const queryId = selectQueryId(info)

    if (isRetryableFailure(result)) {
      if (queryId) {
        savePending(root, resource, fingerprint, intentSummary, queryId, 'unknown')
      }
      const message = queryId
        ? '支付命令超时/网络失败（已按官方规则重试一次），状态不明：请先执行 pay query 查询同一订单，不要新建订单或重复支付'
        : '支付命令超时/网络失败（已按官方规则重试一次），状态不明且未取得查询单号，已停止'
      const payload = payloadBase('unknown', 4, resource, {
        displayText: result.stdout,
        stderr: result.stderr,
        message,
        payload: { attempts, orderNo: queryId?.type === 'order' ? queryId.value : undefined, tradeNo: queryId?.type === 'trade' ? queryId.value : undefined, intentSummary }
      })
      return formatOutput(
        {
          exitCode: 4,
          payload,
          stdout: result.stdout,
          stderr: result.stderr || ownError(message)
        },
        json
      )
    }

    const state = markerState(text, result, 'buyer')
    if (state === 'failed') {
      clearPayState(root)
      const payload = payloadBase('failed', 1, resource, {
        displayText: result.stdout,
        stderr: result.stderr,
        payload: { attempts, intentSummary }
      })
      return formatOutput(
        {
          exitCode: 1,
          payload,
          stdout: result.stdout,
          stderr: result.stderr || ownError('支付命令业务失败')
        },
        json
      )
    }

    if (state === 'success') {
      clearPayState(root)
      const payload = payloadBase('success', 0, resource, {
        displayText: result.stdout,
        stderr: result.stderr,
        payload: {
          attempts,
          intentSummary,
          orderNo: queryId?.type === 'order' ? queryId.value : undefined,
          tradeNo: queryId?.type === 'trade' ? queryId.value : undefined
        }
      })
      return formatOutput({ exitCode: 0, payload, stdout: result.stdout, stderr: result.stderr }, json)
    }

    if (state === 'pending' || state === 'processing') {
      const exitCode = state === 'processing' ? 3 : 2
      const media = extractMediaDirectives(result.stdout)
      const userText = exitCode === 2 || media.length > 0 ? formatPayUserText(result.stdout) : result.stdout
      if (queryId) {
        savePending(root, resource, fingerprint, intentSummary, queryId, state, userText)
      }
      const message =
        state === 'processing'
          ? '支付处理中：原样输出 displayText 后停止；用户表示已支付/继续/查询时执行 pay query 复用同一订单'
          : queryId
            ? '支付待确认：原样完整输出 displayText 后停止（保留支付链接与 MEDIA 行）；用户表示已支付/继续/查询时执行 pay query 复用同一订单'
            : '支付待确认但未取得查询单号，支付会话无法复用，已停止'
      const payload = payloadBase(state, exitCode, resource, {
        displayText: userText,
        stderr: result.stderr,
        message,
        payload: {
          attempts,
          intentSummary,
          media,
          orderNo: queryId?.type === 'order' ? queryId.value : undefined,
          tradeNo: queryId?.type === 'trade' ? queryId.value : undefined
        }
      })
      return formatOutput(
        {
          exitCode,
          payload,
          stdout: userText,
          stderr: appendStderrHint(result.stderr || (queryId ? '' : ownError(message)), '')
        },
        json
      )
    }

    // 状态不明：不自动重试、不新建订单；有查询单号则先保存以便后续查单
    if (queryId) {
      savePending(root, resource, fingerprint, intentSummary, queryId, 'unknown')
    }
    const message = '支付状态不明：请先执行 pay query 查询同一订单，不要新建订单或重复支付'
    const payload = payloadBase('unknown', 4, resource, {
      displayText: result.stdout,
      stderr: result.stderr,
      message,
      payload: {
        attempts,
        intentSummary,
        orderNo: queryId?.type === 'order' ? queryId.value : undefined,
        tradeNo: queryId?.type === 'trade' ? queryId.value : undefined
      }
    })
    return formatOutput(
      { exitCode: 4, payload, stdout: result.stdout, stderr: result.stderr || ownError(message) },
      json
    )
  } finally {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true })
    }
  }
}

function executeQuery(root, pendingState, queryId, json, timeoutMs) {
  const resource = pendingState.resource
  const args = buildQueryArgs(resource, queryId)
  const { result, attempts } = runAlipayWithRetry(args, timeoutMs)
  if (isMissingBinary(result)) {
    const message =
      '未找到 alipay-bot，请先执行 npx -y @alipay/agent-payment@latest install 安装官方支付能力（或按已安装 alipay-payment-skill/references/command-recovery.md 经用户确认后安装 @alipay/agent-payment@1.0.31）'
    const payload = payloadBase('error', 1, resource, {
      message,
      payload: { orderNo: queryId.type === 'order' ? queryId.value : undefined, tradeNo: queryId.type === 'trade' ? queryId.value : undefined }
    })
    return formatOutput({ exitCode: 1, payload, stdout: '', stderr: ownError(message) }, json)
  }

  const text = combinedText(result)
  const info = parseOrderInfo(text)
  const extraOrder = {
    orderNo: queryId.type === 'order' ? queryId.value : undefined,
    tradeNo: queryId.type === 'trade' ? queryId.value : undefined
  }

  if (isRetryableFailure(result)) {
    pendingState.lastStatus = 'unknown'
    savePending(root, resource, pendingState.fingerprint, pendingState.intentSummary, queryId, 'unknown', pendingState.displayText)
    const message =
      '支付状态不明：查询命令超时/网络失败（已按官方规则重试一次），请先执行 pay query 查询同一订单，不要新建订单或重复支付'
    const payload = payloadBase('unknown', 4, resource, {
      displayText: result.stdout,
      stderr: result.stderr,
      message,
      payload: { attempts, intentSummary: pendingState.intentSummary, ...extraOrder }
    })
    return formatOutput(
      { exitCode: 4, payload, stdout: result.stdout, stderr: result.stderr || ownError(message) },
      json
    )
  }

  const state = markerState(text, result, 'query')
  if (state === 'failed') {
    clearPayState(root)
    const payload = payloadBase('failed', 1, resource, {
      displayText: result.stdout,
      stderr: result.stderr,
      payload: { attempts, intentSummary: pendingState.intentSummary, ...extraOrder }
    })
    return formatOutput(
      {
        exitCode: 1,
        payload,
        stdout: result.stdout,
        stderr: result.stderr || ownError('支付查询失败或订单已关闭')
      },
      json
    )
  }

  if (state === 'success') {
    clearPayState(root)
    const payload = payloadBase('success', 0, resource, {
      displayText: result.stdout,
      stderr: result.stderr,
      payload: { attempts, intentSummary: pendingState.intentSummary, ...extraOrder }
    })
    return formatOutput({ exitCode: 0, payload, stdout: result.stdout, stderr: result.stderr }, json)
  }

  if (state === 'processing' || (state === 'success' && !hasSuccess(text))) {
    savePending(root, resource, pendingState.fingerprint, pendingState.intentSummary, queryId, 'processing', pendingState.displayText)
    const message = '支付处理中：原样输出 displayText 后停止；稍后继续时执行 pay query 复用同一订单'
    const payload = payloadBase('processing', 3, resource, {
      displayText: result.stdout,
      stderr: result.stderr,
      message,
      payload: { attempts, intentSummary: pendingState.intentSummary, ...extraOrder }
    })
    return formatOutput({ exitCode: 3, payload, stdout: result.stdout, stderr: result.stderr }, json)
  }

  // 状态不明：保留原订单与原始请求，后续继续查同一订单
  savePending(root, resource, pendingState.fingerprint, pendingState.intentSummary, queryId, 'unknown', pendingState.displayText)
  const message = '支付状态不明：请继续执行 pay query 查询同一订单，不要新建订单或重复支付'
  const payload = payloadBase('unknown', 4, resource, {
    displayText: result.stdout,
    stderr: result.stderr,
    message,
    payload: { attempts, intentSummary: pendingState.intentSummary, ...extraOrder }
  })
  return formatOutput(
    { exitCode: 4, payload, stdout: result.stdout, stderr: result.stderr || ownError(message) },
    json
  )
}
