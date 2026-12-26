import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeWorkspace, removeWorkspace, runCli } from './helpers.mjs'

import http from 'node:http'
import { runOpsProbe } from '../scripts/lib/ops-probe.mjs'

test('ops_probe help, system and app actions', () => {
  const root = makeWorkspace({})
  try {
    const help = runCli(root, ['help'])
    assert.equal(help.status, 0)
    assert.match(help.stdout, /ops_probe/)
    assert.match(help.stdout, /--action <system\|process\|port\|http\|log\|file\|app\|wait>/)

    const system = runCli(root, ['ops_probe', '--action', 'system'])
    assert.equal(system.status, 0, system.stderr)
    assert.match(system.stdout, /系统：/)
    assert.match(system.stdout, /内存：/)
    assert.match(system.stdout, /磁盘（/)

    const app = runCli(root, ['ops_probe', '--action', 'app'])
    assert.equal(app.status, 0, app.stderr)
    assert.match(app.stdout, /应用数据目录|未找到应用数据目录/)
  } finally {
    removeWorkspace(root)
  }
})

test('ops_probe file and log actions read local facts', () => {
  const root = makeWorkspace({
    'src/app.js': 'const port = 3000\nsecond line\nconst host = "localhost"\n',
    'src/notes.txt': 'error: connection refused\ninfo: ok\n',
    'logs/app.log': 'boot\nINFO ready\nerror: failed to bind 3000\nshutdown\n'
  })
  try {
    const read = runCli(root, [
      'ops_probe',
      '--action',
      'file',
      '--path',
      'src/app.js',
      '--mode',
      'read',
      '--startLine',
      '1',
      '--endLine',
      '2'
    ])
    assert.equal(read.status, 0, read.stderr)
    assert.match(read.stdout, /1\| const port = 3000/)
    assert.match(read.stdout, /2\| second line/)

    const search = runCli(root, [
      'ops_probe',
      '--action',
      'file',
      '--path',
      'src',
      '--mode',
      'search',
      '--pattern',
      'port|host',
      '--include',
      '*.js'
    ])
    assert.equal(search.status, 0, search.stderr)
    assert.match(search.stdout, /src\/app\.js:1: const port = 3000/)
    assert.match(search.stdout, /src\/app\.js:3: const host/)

    const list = runCli(root, [
      'ops_probe',
      '--action',
      'file',
      '--path',
      'src',
      '--mode',
      'list',
      '--sort',
      'name'
    ])
    assert.equal(list.status, 0, list.stderr)
    assert.match(list.stdout, /目录 .*src（depth=1/)
    assert.match(list.stdout, /app\.js/)
    assert.match(list.stdout, /notes\.txt/)

    const find = runCli(root, [
      'ops_probe',
      '--action',
      'file',
      '--path',
      'src',
      '--mode',
      'find',
      '--include',
      '*.txt'
    ])
    assert.equal(find.status, 0, find.stderr)
    assert.match(find.stdout, /notes\.txt/)

    const log = runCli(root, [
      'ops_probe',
      '--action',
      'log',
      '--path',
      'logs/app.log',
      '--lines',
      '2',
      '--pattern',
      'error'
    ])
    assert.equal(log.status, 0, log.stderr)
    assert.match(log.stdout, /error: failed to bind 3000/)
    assert.doesNotMatch(log.stdout, /boot/)

    const jsonArgs = runCli(root, [
      'ops_probe',
      '--args',
      '{"action":"file","path":"src/app.js","mode":"read","lines":1}'
    ])
    assert.equal(jsonArgs.status, 0, jsonArgs.stderr)
    assert.match(jsonArgs.stdout, /const port = 3000/)
  } finally {
    removeWorkspace(root)
  }
})

test('ops_probe validates arguments and supports wait', () => {
  const root = makeWorkspace({ 'logs/app.log': 'line1\nline2\n' })
  try {
    const unknown = runCli(root, ['ops_probe', '--action', 'nope'])
    assert.equal(unknown.status, 1)
    assert.match(unknown.stdout, /未知 action/)

    const missing = runCli(root, ['ops_probe'])
    assert.equal(missing.status, 1)
    assert.match(missing.stdout, /未知 action/)

    const badPort = runCli(root, ['ops_probe', '--action', 'port', '--port', '70000'])
    assert.equal(badPort.status, 1)
    assert.match(badPort.stdout, /1~65535/)

    const badHttp = runCli(root, ['ops_probe', '--action', 'http', '--urls', 'ftp://example.com'])
    assert.equal(badHttp.status, 1)
    assert.match(badHttp.stdout, /只支持 http\/https/)

    const waited = runCli(root, [
      'ops_probe',
      '--action',
      'wait',
      '--pid',
      '2147483646',
      '--waitSec',
      '1'
    ])
    assert.equal(waited.status, 0, waited.stderr)
    assert.match(waited.stdout, /已不存在（已退出）/)

    const fileWait = runCli(root, [
      'ops_probe',
      '--action',
      'wait',
      '--path',
      'logs/app.log',
      '--untilBytes',
      '1',
      '--waitSec',
      '1'
    ])
    assert.equal(fileWait.status, 0, fileWait.stderr)
    assert.match(fileWait.stdout, /已达到，提前结束等待/)
  } finally {
    removeWorkspace(root)
  }
})

test('ops_probe http returns response body with includeBody', async () => {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/plain')
    res.end('hello ops probe\nline2')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const port = server.address().port
    const signal = new AbortController().signal
    const body = await runOpsProbe(
      { action: 'http', url: `http://127.0.0.1:${port}`, includeBody: true },
      signal,
      null
    )
    assert.equal(body.success, true)
    assert.match(body.result, /hello ops probe/)
    const verified = await runOpsProbe(
      { action: 'http', url: `http://127.0.0.1:${port}`, verify: true, bodyPattern: 'hello' },
      signal,
      null
    )
    assert.equal(verified.success, true)
    assert.match(verified.result, /验证：/)
    assert.doesNotMatch(verified.result, /line2/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('ops_probe http requests raw.githubusercontent.com directly without mirrors', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (target) => {
    calls.push(String(target))
    return new Response('direct body', {
      status: 200,
      headers: { 'content-type': 'text/plain' }
    })
  }
  try {
    const target = 'https://raw.githubusercontent.com/demo/repo/main/readme.txt'
    const outcome = await runOpsProbe(
      { action: 'http', url: target, includeBody: true },
      new AbortController().signal,
      null
    )
    assert.equal(outcome.success, true)
    assert.deepEqual(calls, [target])
    assert.match(outcome.result, /direct body/)
    assert.doesNotMatch(outcome.result, /测速对比|择优/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('ops_probe file list/find limits and maxChars cap output', () => {
  const files = {}
  for (let i = 0; i < 70; i++) files[`many/f${String(i).padStart(2, '0')}.txt`] = `line ${i}\n`
  files['many/big.txt'] = Array.from({ length: 80 }, (_, i) => `row ${i}`).join('\n')
  const root = makeWorkspace(files)
  try {
    const list = runCli(root, ['ops_probe', '--action', 'file', '--path', 'many', '--mode', 'list', '--limit', '5'])
    assert.equal(list.status, 0, list.stderr)
    assert.match(list.stdout, /仅显示前 5 项/)
    assert.equal((list.stdout.match(/^- /gm) ?? []).length, 5)
    const find = runCli(root, ['ops_probe', '--action', 'file', '--path', 'many', '--mode', 'find', '--include', '*.txt', '--limit', '3'])
    assert.equal(find.status, 0, find.stderr)
    assert.match(find.stdout, /达到上限 3/)
    const capped = runCli(root, ['ops_probe', '--action', 'file', '--path', 'many/big.txt', '--mode', 'read', '--maxChars', '200'])
    assert.equal(capped.status, 0, capped.stderr)
    assert.match(capped.stdout, /已截断/)
  } finally {
    removeWorkspace(root)
  }
})
