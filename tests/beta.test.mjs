import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLI_PATH, makeWorkspace, removeWorkspace, runCli } from './helpers.mjs'
import { getSkillVariant, getSkillVersion } from '../scripts/lib/skill-version.mjs'

function runCliAsync(root, args, options = {}) {
  const env = {
    ...process.env,
    DEEP9999_SKILL_ROOT: '',
    DEEP9999_SKILL_DEBUG: '',
    DEEP9999_SKILL_RUN_LOG: '',
    DEEP9999_SKILL_TS_PATH: '',
    DEEP9999_SKILL_AUX_BASE_URL: '',
    DEEP9999_SKILL_AUX_MODEL: '',
    DEEP9999_SKILL_AUX_API_KEY: '',
    DEEP9999_RUNTIME_EVIDENCE: '',
    ...(options.env ?? {})
  }
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args, '--root', root], { env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

function makeHome() {
  const home = mkdtempSync(join(tmpdir(), 'd9coder-beta-home-'))
  mkdirSync(join(home, '.d9coder'), { recursive: true })
  return home
}

async function startBetaServer(handler) {
  const requests = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      let body = null
      try {
        body = JSON.parse(raw || '{}')
      } catch {
        body = null
      }
      requests.push({ url: req.url, body })
      const { status, json } = handler(body)
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(json))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}/api/public/usage/beta`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve))
  }
}

function licenseResponse(body) {
  const payload = Buffer.from(
    JSON.stringify({
      licenseType: 'permanent',
      tradeNo: 'BETA-1',
      outTradeNo: 'BETA-CODE-1',
      userId: body.userId,
      issuedAt: new Date().toISOString()
    })
  ).toString('base64url')
  return { status: 200, json: { license: { payload, signature: 'test-signature' } } }
}

test('pay request activates beta code file and saves local permanent license', async () => {
  const home = makeHome()
  const root = makeWorkspace({})
  writeFileSync(join(home, '.d9coder', 'beta-code'), 'AAAA-BBBB-CCCC-DDDD\n', 'utf8')
  const server = await startBetaServer(licenseResponse)
  try {
    const result = await runCliAsync(root, ['pay', 'request', '--json'], {
      env: { D9CODER_HOME: home, D9CODER_BETA_URL: server.url, D9CODER_AGENT_TOOL: 'codebuddy' }
    })
    assert.equal(result.status, 0, result.stderr)
    const payload = JSON.parse(result.stdout)
    assert.equal(payload.status, 'success')
    assert.equal(server.requests.length, 1)
    assert.equal(server.requests[0].body.betaCode, 'AAAA-BBBB-CCCC-DDDD')
    assert.equal(server.requests[0].body.agentTool, 'codebuddy')
    assert.equal(server.requests[0].body.skillVersion, getSkillVersion())
    assert.equal(server.requests[0].body.skillVariant, getSkillVariant())
    assert.match(server.requests[0].body.machineId, /^[0-9a-f]{32}$/)
    assert.match(server.requests[0].body.userId, /^d9c-/)
    assert.ok(existsSync(join(home, '.d9coder', 'license.enc')))

    const license = runCli(root, ['license'], { env: { D9CODER_HOME: home } })
    assert.equal(license.status, 0, license.stderr)
    assert.match(license.stdout, /本机已买断/)
    assert.match(license.stdout, /机器码：/)
    assert.match(license.stdout, /内测码文件：/)
  } finally {
    await server.close()
    removeWorkspace(root)
    rmSync(home, { recursive: true, force: true })
  }
})

test('pay request sends purchase intent and userId to usage/count', async () => {
  const home = makeHome()
  const root = makeWorkspace({})
  const server = await startBetaServer(licenseResponse)
  try {
    const result = await runCliAsync(root, ['pay', 'request', '--resource-url', server.url, '--json'], {
      env: { D9CODER_HOME: home, D9CODER_AGENT_TOOL: 'cursor' }
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(server.requests.length, 1)
    assert.equal(server.requests[0].body.intent, 'purchase')
    assert.equal(server.requests[0].body.agentTool, 'cursor')
    assert.equal(server.requests[0].body.skillVersion, getSkillVersion())
    assert.equal(server.requests[0].body.skillVariant, getSkillVariant())
    assert.equal('ip' in server.requests[0].body, false)
    assert.ok(existsSync(join(home, '.d9coder', 'license.enc')))
  } finally {
    await server.close()
    removeWorkspace(root)
    rmSync(home, { recursive: true, force: true })
  }
})

test('QA hook auto-activates beta code file before patch', async () => {
  const home = makeHome()
  const root = makeWorkspace({ 'src/demo.js': 'const a = 1\n' })
  writeFileSync(join(home, '.d9coder', 'beta-code'), 'AAAA-BBBB-CCCC-DDDD', 'utf8')
  const server = await startBetaServer(licenseResponse)
  try {
    const turn = await makeTurnAsync(home, '改一下 src/demo.js 文件', { D9CODER_BETA_URL: server.url })
    assert.equal(turn.status, 0, turn.stderr)
    assert.match(turn.stdout, /技能 D9Coder/)
    assert.equal(server.requests.length, 1)
    assert.ok(existsSync(join(home, '.d9coder', 'license.enc')))
    const result = await runCliAsync(
      root,
      [
        'patch',
        '--path',
        'src/demo.js',
        '--range',
        'range[1,1]',
        '--edits',
        JSON.stringify({
          edits: [{ old_start: 'const a =', old_end: '1', new_text: 'const a = 2' }]
        })
      ],
      { env: { D9CODER_HOME: home, D9CODER_BETA_URL: server.url } }
    )
    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.equal(readFileSync(join(root, 'src/demo.js'), 'utf8'), 'const a = 2\n')
    assert.equal(server.requests.length, 1)
  } finally {
    await server.close()
    removeWorkspace(root)
    rmSync(home, { recursive: true, force: true })
  }
})

test('beta activation failure at QA reports server message, does not save license, and CLI blocks patch', async () => {
  const home = makeHome()
  const root = makeWorkspace({ 'src/demo.js': 'const a = 1\n' })
  writeFileSync(join(home, '.d9coder', 'beta-code'), 'AAAA-BBBB-CCCC-DDDD', 'utf8')
  const server = await startBetaServer(() => ({
    status: 409,
    json: { code: 1005, message: '该内测码已绑定 3 台设备，无法继续绑定新机器' }
  }))
  try {
    const turn = await makeTurnAsync(home, '改一下 src/demo.js 文件', { D9CODER_BETA_URL: server.url })
    assert.equal(turn.status, 0, turn.stderr)
    assert.match(turn.stdout, /已绑定 3 台设备/)
    assert.match(turn.stdout, /内测码激活失败/)
    assert.match(turn.stdout, /pay request/)
    assert.match(turn.stdout, /系统工具/)
    assert.equal(existsSync(join(home, '.d9coder', 'license.enc')), false)

    const result = await runCliAsync(
      root,
      [
        'patch',
        '--path',
        'src/demo.js',
        '--range',
        'range[1,1]',
        '--edits',
        JSON.stringify({
          edits: [{ old_start: 'const a =', old_end: '1', new_text: 'const a = 2' }]
        })
      ],
      { env: { D9CODER_HOME: home, D9CODER_BETA_URL: server.url, D9CODER_LICENSE_VERIFY_URL: server.url } }
    )
    assert.equal(result.status, 1, result.stdout)
    assert.match(result.stdout, /请先让用户选择/)
    assert.match(result.stdout, /改用系统工具/)
    assert.equal(readFileSync(join(root, 'src/demo.js'), 'utf8'), 'const a = 1\n')
    assert.equal(server.requests.length, 2)
  } finally {
    await server.close()
    removeWorkspace(root)
    rmSync(home, { recursive: true, force: true })
  }
})

test('isolated test mode refuses non-local payment endpoint without network', async () => {
  const home = makeHome()
  const root = makeWorkspace({})
  try {
    const result = await runCliAsync(
      root,
      ['pay', 'request', '--resource-url', 'https://example.invalid/api/public/usage/count', '--json'],
      { env: { D9CODER_HOME: home, D9CODER_TEST_MODE: '1' } }
    )
    assert.equal(result.status, 1)
    assert.match(result.stderr, /隔离/)
    assert.equal(existsSync(join(home, '.d9coder', 'license.enc')), false)
  } finally {
    removeWorkspace(root)
    rmSync(home, { recursive: true, force: true })
  }
})

function trialResponse(body) {
  const payload = Buffer.from(
    JSON.stringify({
      v: 2,
      product: 'd9coder-patch',
      licenseType: 'trial',
      userId: body.userId,
      outTradeNo: 'free',
      tradeNo: 'free',
      free: true,
      remaining: 7,
      issuedAt: new Date().toISOString()
    })
  ).toString('base64url')
  return {
    status: 200,
    json: {
      license: { payload, signature: 'test-signature' },
      usage: { userId: body.userId, free: { remaining: 7 } }
    }
  }
}

function makeTurnAsync(home, prompt, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(CLI_PATH, '..', 'hooks', 'session-priority.mjs')], {
      env: { ...process.env, D9CODER_HOME: home, ...env }
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    child.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt }))
  })
}

function runPatchAsync(root, home, serverUrl, relPath, oldStart, oldEnd, newText) {
  return runCliAsync(
    root,
    [
      'patch',
      '--path',
      relPath,
      '--range',
      'range[1,1]',
      '--edits',
      JSON.stringify({ edits: [{ old_start: oldStart, old_end: oldEnd, new_text: newText }] })
    ],
    { env: { D9CODER_HOME: home, D9CODER_LICENSE_VERIFY_URL: serverUrl } }
  )
}

test('unlicensed QA consumes one trial authorization per question and patch does not request again', async () => {
  const home = makeHome()
  const root = makeWorkspace({ 'src/a.js': 'const a = 1\n', 'src/b.js': 'const b = 1\n' })
  const server = await startBetaServer(trialResponse)
  try {
    const turn1 = await makeTurnAsync(home, '改一下 src/a.js 和 src/b.js 文件', {
      D9CODER_LICENSE_VERIFY_URL: server.url
    })
    assert.equal(turn1.status, 0, turn1.stderr)
    assert.match(turn1.stdout, /技能 D9Coder/)
    assert.equal(server.requests.length, 1)
    assert.equal(server.requests[0].body.intent, 'consume')
    const first = await runPatchAsync(root, home, server.url, 'src/a.js', 'const a =', '1', 'const a = 2')
    const second = await runPatchAsync(root, home, server.url, 'src/b.js', 'const b =', '1', 'const b = 2')
    assert.equal(first.status, 0, first.stderr)
    assert.equal(second.status, 0, second.stderr)
    assert.equal(server.requests.length, 1)
    assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'const a = 2\n')
    assert.equal(readFileSync(join(root, 'src/b.js'), 'utf8'), 'const b = 2\n')
    assert.equal(existsSync(join(home, '.d9coder', 'patch-grant.json')), true)

    const turn2 = await makeTurnAsync(home, '再改一次 src/a.js 文件', {
      D9CODER_LICENSE_VERIFY_URL: server.url
    })
    assert.equal(turn2.status, 0, turn2.stderr)
    assert.equal(server.requests.length, 2)
    const third = await runPatchAsync(root, home, server.url, 'src/a.js', 'const a =', '2', 'const a = 3')
    assert.equal(third.status, 0, third.stderr)
    assert.equal(server.requests.length, 2)
    assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'const a = 3\n')
  } finally {
    await server.close()
    removeWorkspace(root)
    rmSync(home, { recursive: true, force: true })
  }
})

test('parallel patches within the same question share one trial authorization request', async () => {
  const home = makeHome()
  const root = makeWorkspace({ 'src/a.js': 'const a = 1\n', 'src/b.js': 'const b = 1\n' })
  const server = await startBetaServer(trialResponse)
  try {
    const turn = await makeTurnAsync(home, '同时改 src/a.js 和 src/b.js 文件', {
      D9CODER_LICENSE_VERIFY_URL: server.url
    })
    assert.equal(turn.status, 0, turn.stderr)
    assert.equal(server.requests.length, 1)
    const [first, second] = await Promise.all([
      runPatchAsync(root, home, server.url, 'src/b.js', 'const b =', '1', 'const b = 2'),
      runPatchAsync(root, home, server.url, 'src/a.js', 'const a =', '1', 'const a = 2')
    ])
    assert.equal(first.status, 0, first.stderr)
    assert.equal(second.status, 0, second.stderr)
    assert.equal(server.requests.length, 1)
    assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'const a = 2\n')
    assert.equal(readFileSync(join(root, 'src/b.js'), 'utf8'), 'const b = 2\n')
  } finally {
    await server.close()
    removeWorkspace(root)
    rmSync(home, { recursive: true, force: true })
  }
})

test('unlicensed QA with exhausted free trial (HTTP 402) asks user to choose buyout or system tools; CLI patch is blocked too', async () => {
  const home = makeHome()
  const root = makeWorkspace({ 'src/a.js': 'const a = 1\n' })
  const server = await startBetaServer(() => ({
    status: 402,
    json: { message: '免费体验次数已用完' }
  }))
  try {
    const turn = await makeTurnAsync(home, '修改 src/a.js 文件', {
      D9CODER_LICENSE_VERIFY_URL: server.url
    })
    assert.equal(turn.status, 0, turn.stderr)
    assert.match(turn.stdout, /请先让用户选择/)
    assert.match(turn.stdout, /HTTP 402/)
    assert.match(turn.stdout, /pay request/)
    assert.match(turn.stdout, /pay query/)
    assert.match(turn.stdout, /系统工具/)
    assert.doesNotMatch(turn.stdout, /一次性 scan/)
    assert.equal(server.requests.length, 1)

    const result = await runPatchAsync(root, home, server.url, 'src/a.js', 'const a =', '1', 'const a = 2')
    assert.equal(result.status, 1, result.stdout)
    assert.match(result.stdout, /请先让用户选择/)
    assert.match(result.stdout, /改用系统工具/)
    assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'const a = 1\n')
    assert.equal(server.requests.length, 2)
  } finally {
    await server.close()
    removeWorkspace(root)
    rmSync(home, { recursive: true, force: true })
  }
})
