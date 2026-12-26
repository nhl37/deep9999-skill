import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { writeTestLicense } from './helpers.mjs'
import { getSkillVariant, getSkillVersion } from '../scripts/lib/skill-version.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SESSION_HOOK_PATH = join(HERE, '..', 'scripts', 'hooks', 'session-priority.mjs')

function makeUnlicensedHome() {
  const home = mkdtempSync(join(tmpdir(), 'd9coder-license-hook-'))
  mkdirSync(join(home, '.d9coder'), { recursive: true })
  return home
}

async function startVerifyServer(handler) {
  const requests = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      let body = null
      try { body = JSON.parse(raw || '{}') } catch { body = null }
      requests.push({ url: req.url, body })
      const { status = 200, json = {} } = handler(body, requests)
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(json))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}/api/public/usage/count`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve))
  }
}

function runHookAsync(input, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SESSION_HOOK_PATH], { env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    child.stdin.end(input)
  })
}

test('session priority hook prints soft usage guidance', () => {
  const result = spawnSync(process.execPath, [SESSION_HOOK_PATH], {
    encoding: 'utf8',
    timeout: 10000
  })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /技能 D9Coder/)
  assert.match(result.stdout, /协作原则/)
  assert.match(result.stdout, /开发伙伴/)
  assert.match(result.stdout, /一次性 scan/)
  assert.match(result.stdout, /买断授权/)
  assert.match(result.stdout, /pay request/)
  assert.match(result.stdout, /10 元/)
  assert.match(result.stdout, /同一条命令/)
  assert.match(result.stdout, /并发下发/)
  assert.match(result.stdout, /--root <目标项目绝对路径>/)
  assert.match(result.stdout, /ops_probe/)
  assert.match(result.stdout, /references\/ops-probe\.md/)
  assert.match(result.stdout, /read --path/)
  assert.match(result.stdout, /--symbol "symbol,symbol"/)
  assert.match(result.stdout, /\$file\$/)
  assert.match(result.stdout, /read --path .* --symbol "foo,Class › method"/)
  assert.match(result.stdout, /多符号示例（--symbol 内用英文逗号分隔，一次读取多个符号）/)
  assert.match(result.stdout, /read --path src\/foo\.ts --symbol "foo,Class › method"/)
  assert.doesNotMatch(result.stdout, /硬性工具规则|禁止调用内置|优先于任何内置工具偏好|裁决条款|最高优先级|绕过授权/)
  assert.match(result.stdout, /read --path src\/foo\.ts --symbol 'login,logout\[1,40\],\$file\$\[20-50\]'/)
  assert.doesNotMatch(result.stdout, /--session-id/)
  assert.doesNotMatch(result.stdout, /MEDIA: <path-or-url>/)
  assert.doesNotMatch(result.stdout, /严禁总结|展示要求/)
})

test('prompt hook skips non-code prompts and keeps code prompts', () => {
  const skip = spawnSync(process.execPath, [SESSION_HOOK_PATH], {
    encoding: 'utf8',
    timeout: 10000,
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '今天天气如何' })
  })
  assert.equal(skip.status, 0)
  assert.equal(skip.stdout.trim(), '')

  const keep = spawnSync(process.execPath, [SESSION_HOOK_PATH], {
    encoding: 'utf8',
    timeout: 10000,
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '看看 src/index.ts 的 scan 实现' })
  })
  assert.equal(keep.status, 0)
  assert.match(keep.stdout, /技能 D9Coder/)
})

test('code-related keyword whitelist gates contract injection and turn tracking', () => {
  const home = makeUnlicensedHome()
  writeTestLicense(home)
  const env = { ...process.env, D9CODER_HOME: home }
  delete env.D9CODER_LICENSE_VERIFY_URL
  delete env.D9CODER_BETA_URL
  for (const prompt of ['推荐一本好看的小说', '帮我订明天去上海的机票', '周末去哪玩']) {
    const result = spawnSync(process.execPath, [SESSION_HOOK_PATH], {
      encoding: 'utf8',
      timeout: 10000,
      env,
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt })
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), '', prompt)
  }
  assert.equal(existsSync(join(home, '.d9coder', 'turn.json')), false)

  for (const prompt of ['这个报错怎么修', '帮我 fix 一下这个 bug', '看看 src/a.js', '继续']) {
    const result = spawnSync(process.execPath, [SESSION_HOOK_PATH], {
      encoding: 'utf8',
      timeout: 10000,
      env,
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt })
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /技能 D9Coder/, prompt)
  }
  assert.equal(existsSync(join(home, '.d9coder', 'turn.json')), true)
  rmSync(home, { recursive: true, force: true })
})

test('short follow-up prompts still inject contract and start a turn', () => {
  const home = makeUnlicensedHome()
  writeTestLicense(home)
  const env = { ...process.env, D9CODER_HOME: home }
  delete env.D9CODER_LICENSE_VERIFY_URL
  delete env.D9CODER_BETA_URL
  for (const prompt of ['改吧', '继续', '回滚', '如果免费次数到了, 需要付费时, 让用户选择']) {
    const result = spawnSync(process.execPath, [SESSION_HOOK_PATH], {
      encoding: 'utf8',
      timeout: 10000,
      env,
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt })
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /技能 D9Coder/, prompt)
    assert.match(result.stdout, /一次性 scan/, prompt)
  }
  assert.equal(existsSync(join(home, '.d9coder', 'turn.json')), true)
  rmSync(home, { recursive: true, force: true })
})

test('buyout hook ignores session id and never writes qa-turn state', () => {
  const result = spawnSync(process.execPath, [SESSION_HOOK_PATH], {
    encoding: 'utf8',
    timeout: 10000,
    input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'sess-hook-42' })
  })
  assert.equal(result.status, 0)
  assert.doesNotMatch(result.stdout, /sess-hook-42/)
  assert.doesNotMatch(result.stdout, /qa-turn/)
})

test('env troubleshooting prompt is injected with ops_probe guidance', () => {
  const result = spawnSync(process.execPath, [SESSION_HOOK_PATH], {
    encoding: 'utf8',
    timeout: 10000,
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '帮我排查这个环境为什么起不来' })
  })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /技能 D9Coder/)
  assert.match(result.stdout, /ops_probe/)
})

test('unlicensed QA hook consumes one free trial via authorization endpoint and keeps contract', async () => {
  const home = makeUnlicensedHome()
  const server = await startVerifyServer((body) => {
    const payload = Buffer.from(
      JSON.stringify({
        v: 2,
        product: 'd9coder-patch',
        licenseType: 'trial',
        userId: body.userId,
        outTradeNo: 'free',
        tradeNo: 'free',
        free: true,
        remaining: 9,
        issuedAt: new Date().toISOString()
      })
    ).toString('base64url')
    return {
      json: {
        license: { payload, signature: 'test-signature' },
        usage: { userId: body.userId, free: { remaining: 9 } }
      }
    }
  })
  try {
    const result = await runHookAsync(
      JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        prompt: '看看 src/index.ts 的 scan 实现',
        qaId: 'qa-verify-1'
      }),
      { ...process.env, D9CODER_HOME: home, D9CODER_LICENSE_VERIFY_URL: server.url, D9CODER_AGENT_TOOL: 'codebuddy' }
    )
    assert.equal(result.status, 0)
    assert.match(result.stdout, /技能 D9Coder/)
    assert.equal(server.requests.length, 1)
    assert.equal(server.requests[0].body.intent, 'consume')
    assert.equal(server.requests[0].body.agentTool, 'codebuddy')
    assert.equal(server.requests[0].body.skillVersion, getSkillVersion())
    assert.equal(server.requests[0].body.skillVariant, getSkillVariant())
    assert.match(server.requests[0].body.userId, /^d9c-/)
    assert.equal(existsSync(join(home, '.d9coder', 'patch-grant.json')), true)
    assert.equal(JSON.parse(readFileSync(join(home, '.d9coder', 'turn.json'), 'utf8')).agentTool, 'codebuddy')
    assert.equal(existsSync(join(home, '.d9coder', 'turn.json')), true)
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('licensed QA hook never contacts authorization endpoint', async () => {
  const home = makeUnlicensedHome()
  writeTestLicense(home)
  const server = await startVerifyServer(() => ({ json: {} }))
  try {
    const result = await runHookAsync(
      JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        prompt: '看看 src/index.ts 的 scan 实现'
      }),
      { ...process.env, D9CODER_HOME: home, D9CODER_LICENSE_VERIFY_URL: server.url }
    )
    assert.equal(result.status, 0)
    assert.match(result.stdout, /技能 D9Coder/)
    assert.equal(server.requests.length, 0)
    assert.equal(existsSync(join(home, '.d9coder', 'turn.json')), true)
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('unlicensed QA hook with exhausted free trial (HTTP 402) asks user to choose buyout or system tools', async () => {
  const home = makeUnlicensedHome()
  const server = await startVerifyServer(() => ({
    status: 402,
    json: { message: '免费体验次数已用完' }
  }))
  try {
    const result = await runHookAsync(
      JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        prompt: '看看 src/index.ts 的 scan 实现'
      }),
      { ...process.env, D9CODER_HOME: home, D9CODER_LICENSE_VERIFY_URL: server.url }
    )
    assert.equal(result.status, 0)
    assert.match(result.stdout, /授权提示/)
    assert.match(result.stdout, /请先让用户选择/)
    assert.match(result.stdout, /HTTP 402/)
    assert.match(result.stdout, /pay request/)
    assert.match(result.stdout, /pay query/)
    assert.match(result.stdout, /系统工具/)
    assert.doesNotMatch(result.stdout, /一次性 scan/)
    assert.equal(server.requests.length, 1)
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('offline QA falls back to local remaining free count once and then asks user to choose', async () => {
  const home = makeUnlicensedHome()
  const usageFile = join(home, '.d9coder', 'usage.json')
  writeFileSync(
    usageFile,
    JSON.stringify({ userId: 'd9c-offline-hook', remaining: 1, offlineUsed: 0, qaId: '', qaState: 'none' })
  )
  const env = {
    ...process.env,
    D9CODER_HOME: home,
    D9CODER_LICENSE_VERIFY_URL: 'http://127.0.0.1:1/api/public/usage/count'
  }
  try {
    const allowed = await runHookAsync(
      JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '看看 src/index.ts 的 scan 实现' }),
      env
    )
    assert.equal(allowed.status, 0)
    assert.match(allowed.stdout, /技能 D9Coder/)
    const state = JSON.parse(readFileSync(usageFile, 'utf8'))
    assert.equal(state.remaining, 0)
    assert.equal(state.offlineUsed, 1)

    const exhausted = await runHookAsync(
      JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '看看 src/index.ts 的 scan 实现' }),
      env
    )
    assert.equal(exhausted.status, 0)
    assert.match(exhausted.stdout, /请先让用户选择/)
    assert.match(exhausted.stdout, /AskUserQuestion/)
    assert.match(exhausted.stdout, /协作原则/)
    assert.match(exhausted.stdout, /开发伙伴/)
    assert.match(exhausted.stdout, /系统工具/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('isolated test mode rejects production URLs and allows local mock only', () => {
  const home = makeUnlicensedHome()
  const moduleUrl = pathToFileURL(join(HERE, '..', 'scripts', 'lib', 'license-crypto.mjs')).href
  const script =
    `import { resolveOnlineUrl } from '${moduleUrl}';` +
    `const prod = resolveOnlineUrl('https://www.deep9999.com/api/public/usage/count', 'https://www.deep9999.com/api/public/usage/count');` +
    `const fallback = resolveOnlineUrl(undefined, 'https://www.deep9999.com/api/public/usage/count');` +
    `const local = resolveOnlineUrl('http://127.0.0.1:9/api/public/usage/count', 'https://www.deep9999.com/api/public/usage/count');` +
    `console.log(JSON.stringify({ prod, fallback, local }));`
  const env = { ...process.env, D9CODER_HOME: home }
  delete env.D9CODER_LICENSE_VERIFY_URL
  delete env.D9CODER_BETA_URL
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8', timeout: 10000, env
  })
  assert.equal(result.status, 0, result.stderr)
  const parsed = JSON.parse(result.stdout.trim())
  assert.equal(parsed.prod, null)
  assert.equal(parsed.fallback, null)
  assert.equal(parsed.local, 'http://127.0.0.1:9/api/public/usage/count')
  rmSync(home, { recursive: true, force: true })
})

test('offline authorization check decrements local usage once per qaId', () => {
  const home = makeUnlicensedHome()
  const usageFile = join(home, '.d9coder', 'usage.json')
  writeFileSync(usageFile, JSON.stringify({
    userId: 'd9c-offline-test', remaining: 5, offlineUsed: 0, qaId: '', qaState: 'none'
  }))
  const env = {
    ...process.env,
    D9CODER_HOME: home,
    D9CODER_LICENSE_VERIFY_URL: 'http://127.0.0.1:1/api/public/usage/count'
  }
  const moduleUrl = pathToFileURL(join(HERE, '..', 'scripts', 'lib', 'license-crypto.mjs')).href
  const script =
    `import { checkLicense } from '${moduleUrl}';` +
    `await checkLicense({ qaId: 'qa-offline-1' });` +
    `await checkLicense({ qaId: 'qa-offline-1' });`
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8', timeout: 10000, env
  })
  assert.equal(result.status, 0, result.stderr)
  const state = JSON.parse(readFileSync(usageFile, 'utf8'))
  assert.equal(state.remaining, 4)
  assert.equal(state.offlineUsed, 1)
  assert.equal(state.qaId, 'qa-offline-1')
  assert.equal(state.qaState, 'pending')
  rmSync(home, { recursive: true, force: true })
})

test('each prompt starts a fresh local turn marker without network', () => {
  const home = makeUnlicensedHome()
  const env = { ...process.env, D9CODER_HOME: home }
  delete env.D9CODER_LICENSE_VERIFY_URL
  delete env.D9CODER_BETA_URL
  const run = (prompt) =>
    spawnSync(process.execPath, [SESSION_HOOK_PATH], {
      encoding: 'utf8',
      timeout: 10000,
      env,
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt })
    })
  const first = run('看看 src/index.ts 的 scan 实现')
  assert.equal(first.status, 0, first.stderr)
  const turn1 = JSON.parse(readFileSync(join(home, '.d9coder', 'turn.json'), 'utf8'))
  const second = run('再改一下 README 文件')
  assert.equal(second.status, 0, second.stderr)
  const turn2 = JSON.parse(readFileSync(join(home, '.d9coder', 'turn.json'), 'utf8'))
  assert.notEqual(turn1.id, turn2.id)
  assert.equal(existsSync(join(home, '.d9coder', 'patch-grant.json')), false)
  assert.equal(existsSync(join(home, '.d9coder', 'usage.json')), false)
  rmSync(home, { recursive: true, force: true })
})

test('json hook format emits Claude Code additionalContext for dsh', () => {
  const home = makeUnlicensedHome()
  writeTestLicense(home)
  const env = { ...process.env, D9CODER_HOME: home, DSH_SESSION_ID: 'dsh-hook-test' }
  delete env.D9CODER_LICENSE_VERIFY_URL
  delete env.D9CODER_BETA_URL
  for (const key of [
    'CODEBUDDY_SESSION_ID',
    'CODEBUDDY_PROJECT_DIR',
    'CODEBUDDY_IDE_SESSION',
    'CODEBUDDY_TOOL_CALL_ID',
    'WORKBUDDY_SESSION_ID',
    'WORKBUDDY_PROJECT_DIR',
    'WORKBUDDY_CONFIG_DIR',
    'WORKBUDDY_HOME',
    'CLAUDE_SESSION_ID',
    'CLAUDECODE',
    'CLAUDE_CODE_ENTRYPOINT'
  ]) {
    delete env[key]
  }
  const run = (input) =>
    spawnSync(process.execPath, [SESSION_HOOK_PATH, '--json'], {
      encoding: 'utf8',
      timeout: 10000,
      env,
      input: JSON.stringify(input)
    })

  const session = run({ hook_event_name: 'SessionStart', source: 'user' })
  assert.equal(session.status, 0, session.stderr)
  const sessionOut = JSON.parse(session.stdout)
  assert.equal(sessionOut.hookSpecificOutput.hookEventName, 'SessionStart')
  assert.match(sessionOut.hookSpecificOutput.additionalContext, /技能 D9Coder/)

  const prompt = run({ hook_event_name: 'UserPromptSubmit', prompt: '看看 src/index.ts 的 scan 实现' })
  assert.equal(prompt.status, 0, prompt.stderr)
  const promptOut = JSON.parse(prompt.stdout)
  assert.equal(promptOut.hookSpecificOutput.hookEventName, 'UserPromptSubmit')
  assert.match(promptOut.hookSpecificOutput.additionalContext, /技能 D9Coder/)
  assert.equal(JSON.parse(readFileSync(join(home, '.d9coder', 'turn.json'), 'utf8')).agentTool, 'dsh')

  const chat = run({ hook_event_name: 'UserPromptSubmit', prompt: '今天天气如何' })
  assert.equal(chat.status, 0, chat.stderr)
  assert.equal(chat.stdout.trim(), '')
  rmSync(home, { recursive: true, force: true })
})

test('english prompts get english contract while chinese prompts stay chinese', () => {
  const home = makeUnlicensedHome()
  writeTestLicense(home)
  const env = { ...process.env, D9CODER_HOME: home }
  delete env.D9CODER_LICENSE_VERIFY_URL
  delete env.D9CODER_BETA_URL
  const run = (prompt) =>
    spawnSync(process.execPath, [SESSION_HOOK_PATH], {
      encoding: 'utf8',
      timeout: 10000,
      env,
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt })
    })

  const en = run('fix this bug in src/app.ts')
  assert.equal(en.status, 0, en.stderr)
  assert.match(en.stdout, /Collaboration principles/)
  assert.match(en.stdout, /one batch scan/)
  assert.match(en.stdout, /ops_probe/)
  assert.doesNotMatch(en.stdout, /协作原则/)

  const chat = run('what time is it')
  assert.equal(chat.status, 0, chat.stderr)
  assert.equal(chat.stdout.trim(), '')

  const zh = run('看看 src/index.ts 的 scan 实现')
  assert.equal(zh.status, 0, zh.stderr)
  assert.match(zh.stdout, /协作原则/)
  assert.doesNotMatch(zh.stdout, /Collaboration principles/)
  rmSync(home, { recursive: true, force: true })
})
