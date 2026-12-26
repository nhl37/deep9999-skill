import { createPublicKey, verify } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

function isIsolatedHome() {
  return Boolean(String(process.env.D9CODER_HOME || '').trim()) ||
    String(process.env.D9CODER_TEST_MODE || '').trim() === '1'
}

// 与 license-crypto 同一本机授权目录；D9CODER_HOME 仅用于测试隔离。
const HOME_DIR = process.env.D9CODER_HOME
  ? join(process.env.D9CODER_HOME, '.d9coder')
  : join(homedir(), '.d9coder')
const ACCOUNT_FILE = join(HOME_DIR, 'account.json')
const DEFAULT_SITE_URL = 'https://www.deep9999.com'
const VERIFY_TIMEOUT_MS = 2000

// 开发者登录凭证验签公钥（Ed25519 SPKI）；私钥只在服务端，公钥泄露无法伪造凭证。
const CREDENTIAL_PUBLIC_KEY_SPKI = 'MCowBQYDK2VwAyEAphtzcThkdoUg/lU6zx1VgmG4R4g7MbJ0F40MvwcDRPI='
const CREDENTIAL_PRODUCT = 'd9coder-developer'
const CREDENTIAL_PUBLIC_KEY = createPublicKey({
  key: Buffer.from(CREDENTIAL_PUBLIC_KEY_SPKI, 'base64'),
  format: 'der',
  type: 'spki'
})

/** 开发者按日服务结算平台地址；隔离/测试环境只允许指向本机 mock。 */
export function developerSiteUrl() {
  const explicit = String(process.env.D9CODER_SITE_URL || '').trim()
  if (isIsolatedHome()) {
    try {
      const host = new URL(explicit).hostname.toLowerCase()
      if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
        return explicit.replace(/\/+$/, '')
      }
    } catch {
      // 隔离环境没有显式本地地址时回退默认展示地址，但绝不发起线上请求
    }
    return DEFAULT_SITE_URL
  }
  return (explicit || DEFAULT_SITE_URL).replace(/\/+$/, '')
}

function verifyUrl() {
  const explicit = String(process.env.D9CODER_DEVELOPER_VERIFY_URL || '').trim()
  if (isIsolatedHome()) {
    if (!explicit) return null
    try {
      const host = new URL(explicit).hostname.toLowerCase()
      if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return explicit
    } catch {
      return null
    }
    return null
  }
  return explicit || `${developerSiteUrl()}/api/public/developer/session/verify`
}

export function developerAccountPath() {
  return ACCOUNT_FILE
}

export function readDeveloperAccount() {
  try {
    const parsed = JSON.parse(readFileSync(ACCOUNT_FILE, 'utf8'))
    if (!parsed || !parsed.credential || typeof parsed.credential !== 'object') return null
    return parsed
  } catch {
    return null
  }
}

export function hasDeveloperAccount() {
  return Boolean(readDeveloperAccount())
}

function writeDeveloperAccount(account) {
  mkdirSync(dirname(ACCOUNT_FILE), { recursive: true })
  writeFileSync(ACCOUNT_FILE, JSON.stringify(account, null, 2), 'utf8')
  chmodSync(ACCOUNT_FILE, 0o600)
}

export function clearDeveloperAccount() {
  try {
    rmSync(ACCOUNT_FILE, { force: true })
  } catch {
    // 清不掉也不影响后续报错
  }
}

/** 离线验签：用内置 Ed25519 公钥校验服务端下发的登录凭证，不联网。 */
export function verifyDeveloperCredential(credential) {
  if (!credential || typeof credential.payload !== 'string' || typeof credential.signature !== 'string') {
    return { ok: false }
  }
  try {
    const valid = verify(null, Buffer.from(credential.payload, 'utf8'),
      CREDENTIAL_PUBLIC_KEY, Buffer.from(credential.signature, 'base64url'))
    if (!valid) return { ok: false }
    const payload = JSON.parse(Buffer.from(credential.payload, 'base64url').toString('utf8'))
    if (!payload || payload.v !== 2 || payload.product !== CREDENTIAL_PRODUCT
      || !Number.isFinite(Number(payload.userId)) || typeof payload.username !== 'string') {
      return { ok: false }
    }
    return { ok: true, user: payload }
  } catch {
    return { ok: false }
  }
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS)
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`服务端返回 HTTP ${response.status}`)
  const parsed = JSON.parse(text)
  if (parsed && parsed.code !== undefined && parsed.code !== 0) {
    throw new Error(parsed.message || '服务端拒绝该请求')
  }
  return parsed?.data ?? parsed
}

/**
 * 登录（仅一次联网）：用「用户名 + 15 分钟临时token」向服务端核验，
 * 验签通过后将 Ed25519 签名凭证存入本机 account.json，此后永久离线授权。
 */
export async function loginDeveloper(options = {}) {
  const username = String(options.username || options.phone || '').trim()
  const tempToken = String(options.token || options.tempToken || process.env.D9CODER_TOKEN || '').trim()
  if (!username || !tempToken) {
    return { ok: false, message: '缺少用户名或临时token：请在网站登录后按「用户名: <用户名> 临时token: <临时token>」发给 AI' }
  }
  try {
    const url = verifyUrl()
    if (!url) {
      throw new Error('隔离/测试环境禁止访问线上校验接口；请把 D9CODER_DEVELOPER_VERIFY_URL 指向 127.0.0.1 本地 mock')
    }
    const data = await postJson(url, { username, tempToken })
    if (!data || data.loggedIn !== true) {
      return { ok: false, message: '用户名或临时token无效/已过期（15 分钟有效），请重新登录获取' }
    }
    const verified = verifyDeveloperCredential(data.credential)
    if (!verified.ok) {
      return { ok: false, message: '服务端下发的登录凭证验签失败，请重试' }
    }
    writeDeveloperAccount({
      credential: data.credential,
      userId: verified.user.userId,
      username: verified.user.username,
      phone: data.phone,
      displayName: data.displayName,
      verifiedAt: new Date().toISOString()
    })
    return { ok: true, user: { ...data, ...verified.user } }
  } catch (error) {
    return { ok: false, message: `登录校验失败：${error.message}` }
  }
}

/** 本轮是否享有「已登录开发者永久免费」：纯本地验签，不发起任何网络请求。 */
export function checkDeveloperFree() {
  const account = readDeveloperAccount()
  if (!account) return { ok: false }
  const verified = verifyDeveloperCredential(account.credential)
  if (!verified.ok) {
    clearDeveloperAccount()
    return { ok: false }
  }
  return { ok: true, offline: true, user: verified.user }
}

export function logoutDeveloper() {
  clearDeveloperAccount()
}
