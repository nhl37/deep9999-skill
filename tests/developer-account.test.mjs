import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { sign } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLI_PATH, makeWorkspace, removeWorkspace } from './helpers.mjs'

// 与服务端 DeveloperCredentialService 默认私钥一致（仅本机测试用）
const TEST_PRIVATE_KEY = {
  key: Buffer.from('MC4CAQAwBQYDK2VwBCIEIH+ZfJ5uPNR62dXAR4eCjA/tVzuPRvkyHJBdLpUxWBSw', 'base64'),
  format: 'der',
  type: 'pkcs8'
}

function runCliAsync(root, args, options = {}) {
  const env = {
    ...process.env,
    DEEP9999_SKILL_ROOT: '',
    DEEP9999_SKILL_DEBUG: '',
    DEEP9999_SKILL_RUN_LOG: '',
    ...(options.env ?? {})
  }
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args, '--root', root], { env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

function makeHome() {
  const home = mkdtempSync(join(tmpdir(), 'd9coder-dev-home-'))
  mkdirSync(join(home, '.d9coder'), { recursive: true })
  return home
}

function signedCredential(userId = 42, username = '13800138000') {
  const payload = {
    v: 2,
    product: 'd9coder-developer',
    userId,
    username,
    issuedAt: new Date().toISOString()
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const signature = sign(null, Buffer.from(encoded, 'utf8'), TEST_PRIVATE_KEY).toString('base64url')
  return { payload: encoded, signature }
}

async function startMockServer() {
  let tempValid = true
  let verifyCalls = 0
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (req.url === '/api/public/developer/session/verify') {
        verifyCalls += 1
        const body = JSON.parse(raw || '{}')
        const valid = tempValid && body.username === '13800138000' && body.tempToken === 'dev-temp-123'
        res.end(JSON.stringify({ code: 0, data: valid
          ? { loggedIn: true, userId: 42, username: body.username, developerFree: true, credential: signedCredential() }
          : { loggedIn: false } }))
        return
      }
      // 未登录时额度用尽：模拟 402
      res.end(JSON.stringify({ code: 402, message: '需要付费' }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    base: `http://127.0.0.1:${port}`,
    get verifyCalls() { return verifyCalls },
    setTempValid(value) { tempValid = value },
    close: () => new Promise((resolve) => server.close(resolve))
  }
}

test('用户名+临时token换取签名凭证后纯本地验签授权，篡改凭证拒绝', async () => {
  const home = makeHome()
  const root = makeWorkspace({ 'a.txt': 'hello' })
  const mock = await startMockServer()
  const env = {
    D9CODER_HOME: home,
    D9CODER_TEST_MODE: '1',
    D9CODER_SITE_URL: mock.base,
    D9CODER_DEVELOPER_VERIFY_URL: `${mock.base}/api/public/developer/session/verify`,
    D9CODER_LICENSE_VERIFY_URL: `${mock.base}/api/public/usage/count`,
    D9CODER_BETA_URL: `${mock.base}/api/public/usage/beta`
  }
  const accountFile = join(home, '.d9coder', 'account.json')
  try {
    const before = await runCliAsync(root, ['account'], { env })
    assert.equal(before.status, 0)
    assert.match(before.stdout, /未登录开发者账号/)

    const badTemp = await runCliAsync(root,
      ['login', '--username', '13800138000', '--token', 'bad-temp'], { env })
    assert.equal(badTemp.status, 1)
    assert.match(badTemp.stdout, /临时token无效\/已过期/)

    const login = await runCliAsync(root,
      ['login', '--username', '13800138000', '--token', 'dev-temp-123'], { env })
    assert.equal(login.status, 0, login.stdout)
    assert.match(login.stdout, /已登录开发者账号/)
    assert.match(login.stdout, /用户号：42/)
    assert.equal(mock.verifyCalls, 2)
    const saved = JSON.parse(readFileSync(accountFile, 'utf8'))
    assert.ok(saved.credential && saved.credential.payload && saved.credential.signature)

    const license = await runCliAsync(root, ['license'], { env })
    assert.equal(license.status, 0)
    assert.match(license.stdout, /离线验签通过/)

    // 临时token作废后，已下发的签名凭证仍可离线授权，且不会再次打服务器
    mock.setTempValid(false)
    const scan = await runCliAsync(root, ['scan', '--keywords', 'hello'], { env })
    assert.equal(scan.status, 0, scan.stdout)
    assert.match(scan.stdout, /关键词/)
    assert.equal(mock.verifyCalls, 2)

    // 篡改签名后立即拒绝授权
    const tampered = JSON.parse(readFileSync(accountFile, 'utf8'))
    tampered.credential.signature = 'AAAA' + tampered.credential.signature.slice(4)
    writeFileSync(accountFile, JSON.stringify(tampered), 'utf8')
    const blocked = await runCliAsync(root, ['scan', '--keywords', 'hello'], { env })
    assert.equal(blocked.status, 1)
    assert.match(blocked.stdout, /注册用户（登录后永久免费）/)
    assert.match(blocked.stdout, /深玖开发/)
    assert.match(blocked.stdout, /用户名: <手机号\/用户号> 临时token: <临时token>/)

    const login2 = await runCliAsync(root,
      ['login', '--username', '13800138000', '--token', 'dev-temp-123'], { env })
    assert.equal(login2.status, 1)
    const logout = await runCliAsync(root, ['logout'], { env })
    assert.equal(logout.status, 0)
    const after = await runCliAsync(root, ['account'], { env })
    assert.match(after.stdout, /未登录开发者账号/)
  } finally {
    await mock.close()
    removeWorkspace(root)
    rmSync(home, { recursive: true, force: true })
  }
})
