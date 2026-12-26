import { execFileSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, hostname, networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { detectAgentTool, normalizeAgentTool } from './agent-tool.mjs'
import { getSkillVariant, getSkillVersion } from './skill-version.mjs'
import { checkDeveloperFree, developerSiteUrl } from './developer-account.mjs'

// 本机授权目录：放在用户主目录，跨项目、跨 IDE、重装 Skill 都不丢。
// D9CODER_HOME 仅用于隔离测试，避免测试污染真实主目录。
const HOME_DIR = process.env.D9CODER_HOME
  ? join(process.env.D9CODER_HOME, '.d9coder')
  : join(homedir(), '.d9coder')
const IDENTITY_FILE = join(HOME_DIR, 'identity')
const LICENSE_FILE = join(HOME_DIR, 'license.enc')
const BETA_CODE_FILE = join(HOME_DIR, 'beta-code')
const USAGE_FILE = join(HOME_DIR, 'usage.json')
const TURN_FILE = join(HOME_DIR, 'turn.json')
const PATCH_GRANT_FILE = join(HOME_DIR, 'patch-grant.json')
const PATCH_GRANT_LOCK_FILE = join(HOME_DIR, 'patch-grant.lock')
const TURN_TTL_MS = 30 * 60 * 1000
const PATCH_GRANT_LOCK_STALE_MS = 10000
const PATCH_GRANT_LOCK_WAIT_MS = 4000
export const USAGE_COUNT_URL = 'https://www.deep9999.com/api/public/usage/count'
export const LICENSE_VERIFY_URL = USAGE_COUNT_URL
const LICENSE_VERIFY_TIMEOUT_MS = 2000

/** D9CODER_HOME / D9CODER_TEST_MODE 是测试隔离标记：隔离环境下禁止访问线上接口，避免测试数据污染真实数据。
 *  测试需要模拟权限校验时，显式把 URL 指向 127.0.0.1 / localhost 本地 mock 即可。 */
export function isIsolatedHome() {
  return Boolean(String(process.env.D9CODER_HOME || '').trim()) ||
    String(process.env.D9CODER_TEST_MODE || '').trim() === '1'
}

function isLocalOnlineUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

/** 真实环境：显式 URL 优先，否则默认接口；隔离/测试环境：只允许本地 mock，禁止回退或指向线上地址。 */
export function resolveOnlineUrl(explicitUrl, defaultUrl) {
  const explicit = String(explicitUrl || '').trim()
  if (isIsolatedHome()) {
    if (!explicit) {
      return null
    }
    return isLocalOnlineUrl(explicit) ? explicit : null
  }
  return explicit || defaultUrl
}

const QA_INPUT_KEYS = ['qaId', 'qa_id', 'questionId', 'question_id', 'turnId', 'turn_id', 'messageId', 'message_id']

// 内置混淆密钥：只防"直接看内容和随手改"，不防逆向（10 元档位够用）。
// 真正的门槛是服务端签名 + 本机授权文件本身；懂技术的人想伪造随他。
const KEY_SEED = 'd9coder-local-license-v2-2026'
const ENC_KEY = createHash('sha256').update(KEY_SEED).digest()

export function homeDir() {
  return HOME_DIR
}

export function licensePath() {
  return LICENSE_FILE
}

export function identityPath() {
  return IDENTITY_FILE
}

function writePrivateFile(path, data) {
  mkdirSync(HOME_DIR, { recursive: true })
  writeFileSync(path, data)
  try {
    chmodSync(path, 0o600)
  } catch {
    // chmod 失败不阻断
  }
}

/** 读取/生成本机匿名 userId，跨项目永久复用；并发首次调用用 wx 排他创建，避免同机出现两个身份。 */
export function resolveIdentity() {
  if (existsSync(IDENTITY_FILE)) {
    const value = readFileSync(IDENTITY_FILE, 'utf8').trim()
    if (value) {
      return value
    }
  }
  const id = `d9c-${randomBytes(16).toString('hex')}`
  mkdirSync(HOME_DIR, { recursive: true })
  try {
    writeFileSync(IDENTITY_FILE, `${id}\n`, { flag: 'wx', mode: 0o600 })
    return id
  } catch (error) {
    if (error?.code === 'EEXIST') {
      for (let i = 0; i < 10; i += 1) {
        try {
          const existing = readFileSync(IDENTITY_FILE, 'utf8').trim()
          if (existing) {
            return existing
          }
        } catch {
          // 文件刚被删除或暂不可读，稍后重试
        }
        const waitUntil = Date.now() + 20
        while (Date.now() < waitUntil) {
          // 短暂等待并发进程写完 identity
        }
      }
    }
    return id
  }
}

export function betaCodePath() {
  return BETA_CODE_FILE
}

/** 读取用户手动复制到固定位置的内测码文件；没有或为空返回 null。 */
export function readBetaCodeFile() {
  if (!existsSync(BETA_CODE_FILE)) {
    return null
  }
  try {
    const code = readFileSync(BETA_CODE_FILE, 'utf8').replace(/^\uFEFF/, '').trim()
    return code || null
  } catch {
    return null
  }
}

function rawMachineId() {
  try {
    if (process.platform === 'linux') {
      for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        if (existsSync(file)) {
          const value = readFileSync(file, 'utf8').trim()
          if (value) {
            return value
          }
        }
      }
    } else if (process.platform === 'darwin') {
      const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
        encoding: 'utf8',
        timeout: 3000
      })
      const match = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)
      if (match) {
        return match[1]
      }
    } else if (process.platform === 'win32') {
      const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], {
        encoding: 'utf8',
        timeout: 3000
      })
      const match = out.match(/MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]+)/)
      if (match) {
        return match[1]
      }
    }
  } catch {
    // 读不到系统标识时退回主机名 + 网卡 MAC
  }
  const macs = []
  try {
    for (const list of Object.values(networkInterfaces())) {
      for (const item of list ?? []) {
        if (!item.internal && item.mac && item.mac !== '00:00:00:00:00:00') {
          macs.push(item.mac)
        }
      }
    }
  } catch {
    // ignore
  }
  macs.sort()
  return `${hostname()}|${macs.join(',')}`
}

/** 硬件派生的机器码：用于内测码 3 台机器绑定与展示，不能用可复制的随机 identity 代替。 */
export function getMachineId() {
  return createHash('sha256').update(`d9coder-machine-v1:${rawMachineId()}`).digest('hex').slice(0, 32)
}

/** AES-256-GCM 加密写入授权文件。 */
export function saveLicense(license) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', ENC_KEY, iv)
  const plaintext = Buffer.from(JSON.stringify(license), 'utf8')
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  const packed = Buffer.concat([iv, tag, encrypted])
  writePrivateFile(LICENSE_FILE, packed)
}

/** 解密读取授权文件；文件损坏/被改/无文件均返回 null。 */
export function loadLicense() {
  if (!existsSync(LICENSE_FILE)) {
    return null
  }
  try {
    const packed = readFileSync(LICENSE_FILE)
    if (packed.length < 28) {
      return null
    }
    const iv = packed.subarray(0, 12)
    const tag = packed.subarray(12, 28)
    const encrypted = packed.subarray(28)
    const decipher = createDecipheriv('aes-256-gcm', ENC_KEY, iv)
    decipher.setAuthTag(tag)
    const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()])
    const data = JSON.parse(plaintext.toString('utf8'))
    return data && typeof data === 'object' ? data : null
  } catch {
    return null
  }
}

export function hasValidLicense() {
  const data = loadLicense()
  if (!data) {
    return false
  }
  // 仅永久买断授权算买断；免费体验/trial 授权不得计为已买断。
  return (
    data.licenseType === 'permanent' &&
    data.free !== true &&
    typeof data.tradeNo === 'string' &&
    data.tradeNo.length > 0 &&
    typeof data.userId === 'string' &&
    data.userId.length > 0
  )
}

export function usagePath() {
  return USAGE_FILE
}

function defaultUsageState() {
  return { userId: resolveIdentity(), remaining: 0, offlineUsed: 0, qaId: '', qaState: 'none' }
}

export function readUsageState() {
  const fallback = defaultUsageState()
  if (!existsSync(USAGE_FILE)) {
    return fallback
  }
  try {
    const parsed = JSON.parse(readFileSync(USAGE_FILE, 'utf8'))
    if (!parsed || typeof parsed !== 'object') {
      return fallback
    }
    const remaining = Number(parsed.remaining)
    const offlineUsed = Number(parsed.offlineUsed)
    const qaId = typeof parsed.qaId === 'string' ? parsed.qaId : ''
    const qaState = parsed.qaState === 'synced' || parsed.qaState === 'pending' ? parsed.qaState : 'none'
    return {
      userId: typeof parsed.userId === 'string' && parsed.userId ? parsed.userId : fallback.userId,
      remaining: Number.isFinite(remaining) ? remaining : 0,
      offlineUsed: Number.isFinite(offlineUsed) && offlineUsed > 0 ? Math.floor(offlineUsed) : 0,
      qaId,
      qaState
    }
  } catch {
    return fallback
  }
}

export function writeUsageState(state) {
  mkdirSync(HOME_DIR, { recursive: true })
  const temp = `${USAGE_FILE}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`)
  try {
    chmodSync(temp, 0o600)
  } catch {
    // chmod 失败不阻断
  }
  renameSync(temp, USAGE_FILE)
}

/** 每个用户提问由 hook 写入新的问题标记（纯本地，不联网）；同一问题内的多次 patch 复用一次核销授权。 */
function agentFileSuffix(agentTool) {
  const normalized = normalizeAgentTool(agentTool)
  return normalized && normalized !== 'unknown' ? normalized : ''
}

function turnFilePathFor(agentTool) {
  const suffix = agentFileSuffix(agentTool)
  return suffix ? join(HOME_DIR, `turn.${suffix}.json`) : null
}

function patchGrantFilePathFor(agentTool) {
  const suffix = agentFileSuffix(agentTool)
  return suffix ? join(HOME_DIR, `patch-grant.${suffix}.json`) : null
}

/** 每个用户提问由 hook 写入新的问题标记（纯本地，不联网）；同一问题内的多次 patch 复用一次核销授权。
 *  除共享 turn.json 外再按 agentTool 写一份，避免多个 Agent 工具共用同一个 HOME 时互相覆盖。 */
export function beginTurn(agentTool) {
  const id = `turn-${Date.now().toString(36)}-${randomBytes(8).toString('hex')}`
  const detected = normalizeAgentTool(agentTool) || detectAgentTool()
  const payload = `${JSON.stringify({ v: 1, id, ts: Date.now(), agentTool: detected })}\n`
  writePrivateFile(TURN_FILE, payload)
  const scoped = turnFilePathFor(detected)
  if (scoped) {
    writePrivateFile(scoped, payload)
  }
  return id
}

/** 确保存在有效 turn 标记：hook 已写则复用，未写/过期/属于其他 Agent 工具时才补一个，避免无 hook 时每条 CLI 命令都重复核销。 */
export function ensureTurn() {
  const detected = detectAgentTool()
  if (currentTurn(detected)) {
    return
  }
  beginTurn(detected)
}

export function resolveAgentTool() {
  const explicit = normalizeAgentTool(process.env.D9CODER_AGENT_TOOL)
  if (explicit) {
    return explicit
  }
  const detected = detectAgentTool()
  const turn = currentTurn(detected)
  if (turn && turn.agentTool) {
    return turn.agentTool
  }
  return detected
}

function readTurnFile(path) {
  if (!existsSync(path)) {
    return null
  }
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (!parsed || parsed.v !== 1 || typeof parsed.id !== 'string' || !parsed.id) {
      return null
    }
    const ts = Number(parsed.ts)
    if (!Number.isFinite(ts) || Date.now() - ts > TURN_TTL_MS || ts > Date.now() + 60000) {
      return null
    }
    const agentTool = typeof parsed.agentTool === 'string' ? normalizeAgentTool(parsed.agentTool) : ''
    return { id: parsed.id, ts, agentTool }
  } catch {
    return null
  }
}

function currentTurn(agentTool) {
  const wanted = normalizeAgentTool(agentTool)
  if (wanted && wanted !== 'unknown') {
    const scopedPath = turnFilePathFor(wanted)
    const scoped = scopedPath ? readTurnFile(scopedPath) : null
    if (scoped && (!scoped.agentTool || scoped.agentTool === wanted)) {
      return scoped
    }
    const shared = readTurnFile(TURN_FILE)
    if (!shared) {
      return null
    }
    if (!shared.agentTool || shared.agentTool === 'unknown' || shared.agentTool === wanted) {
      return shared
    }
    return null
  }
  return readTurnFile(TURN_FILE)
}

function readPatchGrantFile(path, turnId, userId) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    const trial = parsed?.trial
    if (
      !parsed ||
      parsed.v !== 1 ||
      parsed.turnId !== turnId ||
      parsed.userId !== userId ||
      !trial ||
      typeof trial !== 'object' ||
      trial.licenseType !== 'trial' ||
      trial.free !== true ||
      trial.userId !== userId
    ) {
      return null
    }
    return { ok: true, remaining: Number(parsed.remaining) || 0, trial, reused: true }
  } catch {
    return null
  }
}

function readPatchGrant(turnId, userId, agentTool) {
  if (!turnId || !userId) {
    return null
  }
  const scopedPath = patchGrantFilePathFor(agentTool)
  if (scopedPath) {
    const scoped = readPatchGrantFile(scopedPath, turnId, userId)
    if (scoped) {
      return scoped
    }
  }
  return readPatchGrantFile(PATCH_GRANT_FILE, turnId, userId)
}

function writePatchGrant(turnId, userId, trial, remaining, agentTool) {
  mkdirSync(HOME_DIR, { recursive: true })
  const content = `${JSON.stringify({ v: 1, turnId, userId, remaining, trial, ts: Date.now() })}\n`
  const writeOne = (path) => {
    const temp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    writeFileSync(temp, content)
    try {
      chmodSync(temp, 0o600)
    } catch {
      // chmod 失败不阻断
    }
    renameSync(temp, path)
  }
  writeOne(PATCH_GRANT_FILE)
  const scopedPath = patchGrantFilePathFor(agentTool)
  if (scopedPath) {
    writeOne(scopedPath)
  }
}

async function acquirePatchGrantLock() {
  const deadline = Date.now() + PATCH_GRANT_LOCK_WAIT_MS
  while (Date.now() < deadline) {
    try {
      writeFileSync(PATCH_GRANT_LOCK_FILE, `${process.pid}\n`, { flag: 'wx', mode: 0o600 })
      return true
    } catch (error) {
      if (error?.code !== 'EEXIST') {
        return false
      }
      try {
        if (Date.now() - statSync(PATCH_GRANT_LOCK_FILE).mtimeMs > PATCH_GRANT_LOCK_STALE_MS) {
          rmSync(PATCH_GRANT_LOCK_FILE, { force: true })
          continue
        }
      } catch {
        // 锁文件已消失，直接重试
      }
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
  }
  return false
}

function releasePatchGrantLock() {
  try {
    rmSync(PATCH_GRANT_LOCK_FILE, { force: true })
  } catch {
    // 释放失败不阻断
  }
}

function resolveQaId(input = {}) {
  for (const key of QA_INPUT_KEYS) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }
  return `d9c-qa-${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`
}

async function verifyLicenseOnline({ qaId, state, timeoutMs = LICENSE_VERIFY_TIMEOUT_MS }) {
  const url = resolveOnlineUrl(process.env.D9CODER_LICENSE_VERIFY_URL, LICENSE_VERIFY_URL)
  if (!url) {
    throw new Error('隔离/测试环境禁止访问线上授权接口；测试请把 D9CODER_LICENSE_VERIFY_URL 指向 127.0.0.1 本地 mock')
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      intent: 'verify',
      userId: state.userId,
      qaId,
      agentTool: resolveAgentTool(),
      skillVersion: getSkillVersion(),
      skillVariant: getSkillVariant()
    }),
    signal: AbortSignal.timeout(timeoutMs)
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`授权校验返回 HTTP ${response.status}`)
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('授权校验响应不是合法 JSON')
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('授权校验响应格式不正确')
  }
  const remaining = Number(parsed.usage?.free?.remaining ?? parsed.remaining)
  if (!Number.isFinite(remaining)) {
    throw new Error('授权校验响应缺少 remaining')
  }
  // 买断状态只以本机永久授权文件为准；服务端 licensed/free 仅表示免费体验或统计状态。
  const licensed = hasValidLicense()
  return {
    licensed,
    remaining,
    freeRemaining: remaining,
    needPay: !licensed && (parsed.needPay === true || remaining < 0),
    online: true
  }
}

/** 未买断时做一次授权校验；服务器不可达时按本地免费次数继续。 */
export async function checkLicense(input = {}, options = {}) {
  if (hasValidLicense()) {
    return { licensed: true, remaining: null, needPay: false, online: false }
  }
  const developer = checkDeveloperFree()
  if (developer.ok) {
    return { licensed: true, developerFree: true, developerUser: developer.user, remaining: null, needPay: false, online: !developer.offline }
  }
  const qaId = resolveQaId(input)
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : LICENSE_VERIFY_TIMEOUT_MS
  let state = readUsageState()
  try {
    const result = await verifyLicenseOnline({ qaId, state, timeoutMs })
    writeUsageState({
      userId: state.userId,
      remaining: result.remaining,
      offlineUsed: 0,
      qaId,
      qaState: 'synced'
    })
    return result
  } catch {
    state = readUsageState()
    if (state.qaId !== qaId || state.qaState !== 'pending') {
      if (state.remaining > 0) {
        state.remaining -= 1
        state.offlineUsed += 1
      }
      state.qaId = qaId
      state.qaState = 'pending'
      writeUsageState(state)
    }
    return {
      licensed: false,
      remaining: state.remaining,
      needPay: state.remaining <= 0,
      online: false
    }
  }
}

/** 从服务端 /usage/count 成功响应里提取并落盘 license。 */
export function captureLicenseFromResponse(text) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return false
  }
  // 兼容 {license:{payload,signature}} 与 {data:{license:...}} 等包装。
  const findLicense = (node) => {
    if (!node || typeof node !== 'object') {
      return null
    }
    if (node.license && typeof node.license === 'object') {
      return node.license
    }
    for (const value of Object.values(node)) {
      const found = findLicense(value)
      if (found) {
        return found
      }
    }
    return null
  }
  const lic = findLicense(parsed)
  if (!lic || typeof lic.payload !== 'string') {
    return false
  }
  let payload
  try {
    payload = JSON.parse(Buffer.from(lic.payload, 'base64url').toString('utf8'))
  } catch {
    return false
  }
  if (payload.licenseType !== 'permanent' || payload.free === true || !payload.tradeNo || !payload.userId) {
    return false
  }
  saveLicense({
    v: 1,
    licenseType: 'permanent',
    userId: payload.userId,
    tradeNo: payload.tradeNo,
    outTradeNo: payload.outTradeNo || '',
    signature: lic.signature || '',
    issuedAt: payload.issuedAt || new Date().toISOString()
  })
  return true
}

/** 未买断时在 QA 提问阶段向服务端核销一次免费体验额度；同一问题只向服务器请求 1 次，后续调用复用本次 trial 授权。
 *  只返回本次授权，绝不写入买断文件；下一次提问由 hook 更新 turn 标记后自然失效。 */
export async function requestFreePatchAuthorization(input = {}) {
  const url = resolveOnlineUrl(process.env.D9CODER_LICENSE_VERIFY_URL, LICENSE_VERIFY_URL)
  if (!url) {
    return { ok: false, remaining: 0, message: '隔离/测试环境禁止访问线上授权接口' }
  }
  const state = readUsageState()
  const qaId = resolveQaId(input)
  const detectedAgent = detectAgentTool()
  const turn = currentTurn(detectedAgent)
  const grantAgent = turn ? turn.agentTool || detectedAgent : detectedAgent
  if (turn) {
    const cached = readPatchGrant(turn.id, state.userId, grantAgent)
    if (cached) {
      return cached
    }
  }
  let lockHeld = false
  if (turn) {
    lockHeld = await acquirePatchGrantLock()
    if (lockHeld) {
      const cached = readPatchGrant(turn.id, state.userId, grantAgent)
      if (cached) {
        releasePatchGrantLock()
        return cached
      }
    } else {
      // 同批并行 patch 时等持锁进程写入结果，避免重复请求与重复扣额度
      const deadline = Date.now() + PATCH_GRANT_LOCK_WAIT_MS
      while (Date.now() < deadline) {
        const cached = readPatchGrant(turn.id, state.userId, grantAgent)
        if (cached) {
          return cached
        }
        await new Promise((resolve) => setTimeout(resolve, 80))
      }
    }
  }
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: 'consume',
        userId: state.userId,
        qaId,
        agentTool: resolveAgentTool(),
        skillVersion: getSkillVersion(),
        skillVariant: getSkillVariant()
      }),
      signal: AbortSignal.timeout(LICENSE_VERIFY_TIMEOUT_MS)
    })
    const text = await response.text()
    if (!response.ok) {
      return {
        ok: false,
        remaining: 0,
        needPay: response.status === 402,
        message: `授权核销返回 HTTP ${response.status}`
      }
    }
    const parsed = JSON.parse(text)
    const remaining = Number(parsed.usage?.free?.remaining ?? 0)
    const lic = parsed.license
    if (!lic || typeof lic.payload !== 'string') {
      return { ok: false, remaining, message: '未返回免费体验授权' }
    }
    const payload = JSON.parse(Buffer.from(lic.payload, 'base64url').toString('utf8'))
    if (payload.licenseType !== 'trial' || payload.free !== true) {
      return { ok: false, remaining, message: '服务端返回的不是免费体验授权' }
    }
    if (turn) {
      try {
        writePatchGrant(turn.id, state.userId, payload, remaining, grantAgent)
      } catch {
        // 授权缓存写失败不影响本次核销
      }
    }
    return { ok: true, remaining, trial: payload }
  } catch (error) {
    return { ok: false, remaining: 0, message: error instanceof Error ? error.message : String(error) }
  } finally {
    if (lockHeld) {
      releasePatchGrantLock()
    }
  }
}

/** QA 提问阶段判断本轮是否继续使用 D9Coder：已买断直接放行；未买断核销 1 次免费体验额度。
 *  免费次数用完（HTTP 402）或离线且本地次数为 0 时返回 allowed:false、needPay:true，由调用方让用户选择。 */
export async function authorizeQa(input = {}) {
  if (hasValidLicense()) {
    return { allowed: true, licensed: true, remaining: null, needPay: false, online: false }
  }
  const developer = checkDeveloperFree()
  if (developer.ok) {
    return { allowed: true, licensed: true, developerFree: true, remaining: null, needPay: false, online: !developer.offline }
  }
  const free = await requestFreePatchAuthorization(input)
  if (free.ok) {
    return {
      allowed: true,
      licensed: false,
      remaining: free.remaining,
      needPay: false,
      online: true
    }
  }
  if (free.needPay) {
    return {
      allowed: false,
      licensed: false,
      remaining: Number.isFinite(free.remaining) ? free.remaining : 0,
      needPay: true,
      message: free.message,
      online: true
    }
  }
  // 离线/服务不可达：按本地剩余免费次数兜底
  const qaId = resolveQaId(input)
  const state = readUsageState()
  if (state.remaining > 0) {
    state.remaining -= 1
    state.offlineUsed += 1
    state.qaId = qaId
    state.qaState = 'pending'
    writeUsageState(state)
    return {
      allowed: true,
      licensed: false,
      remaining: state.remaining,
      needPay: false,
      online: false
    }
  }
  return {
    allowed: false,
    licensed: false,
    remaining: state.remaining,
    needPay: true,
    message: free.message,
    online: false
  }
}

/** 次数用尽时的二选一提示，hook 与 CLI 共用同一份文案。 */
export function authorizationChoicePrompt(cliPath, detail = '', reason = '免费体验次数已用完，需要付费', lang = 'zh') {
  const site = developerSiteUrl()
  if (lang === 'en') {
    return [
      '- D9Coder authorization:',
      ` ${reason}${detail ? ` (${detail})` : ''}.`,
      ` Registration / login site: [深玖开发](${site}) (${site})`,
      ' Ask the user to choose first: call AskUserQuestion with the title "Deep9999(D9Coder) free trials are used up — how should this turn proceed?" and the options "Buy out (10 CNY)", "Register user (free forever after login)" and "Use system tools", then let the user pick:',
      ` 1) Buy out: run node ${cliPath} pay request --intent-summary "Original request: <goal>" for a one-time 10 CNY buyout, print its stdout verbatim (keep the payment link and MEDIA line so the QR code shows in chat) and stop; after the user pays and confirms, run node ${cliPath} pay query, confirm the license and continue with D9Coder;`,
      ` 2) Register user: show the site link above to the user so they can register / log in and get a 15-minute temporary token; then ask the user to reply in chat in the exact format "用户名: <phone/user id> 临时token: <temp token>" (never ask the user to run any terminal command), and let the AI run node ${cliPath} login --username <username> --token <temp token> to verify once and save the server-signed credential locally — afterwards authorization is verified offline by signature and D9Coder skips the buyout check forever;`,
      ' 3) Use system tools: skip D9Coder scan/search/read/patch for this turn and use built-in Read/Grep/Glob/Edit/Write, the IDE or another editor instead.'
    ].join('\n')
  }
  return [
    '- D9Coder 授权提示：',
    ` ${reason}${detail ? `（${detail}）` : ''}。`,
    ` 注册/登录网站：[深玖开发](${site})（${site}）`,
    ' 请先让用户选择：请调用 AskUserQuestion 弹出选择框，标题固定使用「Deep9999(D9Coder) 免费次数已经用完,  本次如何处理?」，选项为「付费买断（10 元）」、「注册用户（登录后永久免费）」和「改用系统工具」，由用户点选：',
    ` 1) 付费买断：由 AI 直接执行 node ${cliPath} pay request --intent-summary "原始请求：<本次改动目的>" 发起 10 元一次性买断，原样完整输出其 stdout（保留支付链接与 MEDIA 行，在对话中展示支付二维码）后停止；用户扫码支付并告知后，由 AI 执行 node ${cliPath} pay query 确认授权，再继续使用 D9Coder；`,
    ` 2) 注册用户：先把上面的网站链接展示给用户，让用户在网站注册/登录并获取「15 分钟有效的临时token」；然后请用户直接在对话中按格式回复「用户名: <手机号/用户号> 临时token: <临时token>」，不要让用户执行任何命令行；由 AI 执行 node ${cliPath} login --username <用户名> --token <临时token> 完成一次联网校验，服务端下发签名登录凭证保存在本机；之后仅本地验签、不再联网，直接跳过买断审核，永久免费；`,
    ' 3) 改用系统工具：本轮不使用 D9Coder 的 scan/search/read/patch，直接使用内置 Read/Grep/Glob/Edit/Write、IDE 或其他系统编辑器。'
  ].join('\n')
}
