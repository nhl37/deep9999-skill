import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateAuxDecision } from '../scripts/lib/aux-ai.mjs'
import { runScan, SCAN_NOTICE } from '../scripts/lib/scan.mjs'
import { formatCoreScanContent } from '../scripts/lib/scan-format.mjs'
import { truncateLongLine } from '../scripts/lib/long-line.mjs'
import { makeWorkspace, removeWorkspace } from './helpers.mjs'

function scanFixture() {
  return {
    'src/a.js': [
      'export function handler() {',
      '  const alpha = find(1)',
      '  return alpha + 1',
      '}',
      'const alpha = outside()',
      ''
    ].join('\n'),
    'src/b.js': 'export const alpha = 2\nexport const beta = 3\n',
    'node_modules/pkg/index.js': 'const alpha = 9\n',
    'dist/app.js': 'const alpha = 8\n'
  }
}

async function startMockAux(responder) {
  const requests = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      let parsed = null
      try {
        parsed = JSON.parse(body)
      } catch {
        parsed = null
      }
      requests.push({ url: req.url, headers: req.headers, body: parsed })
      const content = responder(parsed, requests.length)
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          choices: [{ message: { content } }]
        })
      )
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve))
  }
}

test('scan with keywords produces in-memory tiered report and filters ignored dirs', async () => {
  const root = makeWorkspace(scanFixture())
  try {
    const report = await runScan(root, { keywords: 'alpha', contextLines: 0 })
    assert.ok(report.startsWith(SCAN_NOTICE))
    assert.match(report, /关键词：alpha/)
    assert.match(report, /命中：4 处 \/ 2 个文件/)
    assert.doesNotMatch(report, /目录结构（已过滤）：/)
    assert.match(report, /关键词（1 个）：alpha 4 处/)
    assert.doesNotMatch(report, /## 扫描结果/)
    assert.doesNotMatch(report, /忽略目录：/)
    assert.match(report, /src\/a\.js[\s\S]*alpha: r2 \| const alpha = find\(1\)/)
    assert.match(report, /alpha: r5 \| const alpha = outside\(\)/)
    assert.match(report, /src\/b\.js[\s\S]*alpha: r1 \| export const alpha = 2/)
    assert.doesNotMatch(report, /node_modules\/|dist\//)
    assert.doesNotMatch(report, /pkg\/index\.js/)
    assert.doesNotMatch(report, /dist\/app\.js/)
    assert.doesNotMatch(report, /range\[/)
    assert.match(report, /L1 src\/a\.js \([^)]* · 命中\d+行\)\nL2 函数 handler \[1,4\]/)
    const stateEntries = readdirSync(join(root, '.deep9999-skill'))
    assert.deepEqual(stateEntries, ['filters.json'])

    const merged = await runScan(root, { keywords: 'alpha', contextLines: 1 })
    assert.match(merged, /src\/a\.js[\s\S]*alpha: r2 \| const alpha = find\(1\)/)
    assert.match(merged, /alpha: r5 \| const alpha = outside\(\)/)
    assert.doesNotMatch(merged, /range\[4,5\]（文件级）/)

    const noHit = await runScan(root, { keywords: 'notfound' })
    assert.match(noHit, /0 处命中/)
  } finally {
    removeWorkspace(root)
  }
})

test('scan falls back to built-in symbol-tree renderer when core is disabled', async () => {
  const root = makeWorkspace(scanFixture())
  const prev = process.env.DEEP9999_SKILL_CORE
  process.env.DEEP9999_SKILL_CORE = '0'
  try {
    const report = await runScan(root, { keywords: 'alpha', contextLines: 0 })
    assert.match(report, /命中：4 处 \/ 2 个文件（扫描 2 个文件）/)
    assert.match(report, /L1 src\/a\.js\nL2 函数 handler \[1,4\]/)
    assert.match(report, /L2 常量 alpha \[5,5\]\n {2}r5 \| const alpha = outside\(\)/)
    assert.match(report, /L1 src\/b\.js\nL2 常量 alpha \[1,1\]\n {2}r1 \| export const alpha = 2/)
    assert.doesNotMatch(report, /range\[/)
  } finally {
    if (prev === undefined) {
      delete process.env.DEEP9999_SKILL_CORE
    } else {
      process.env.DEEP9999_SKILL_CORE = prev
    }
    removeWorkspace(root)
  }
})

test('scan respects budgets and reports truncation', async () => {
  const fixture = {}
  for (let index = 1; index <= 12; index++) {
    fixture[`src/f${index}.js`] = `const alpha = ${index}\n`
  }
  const root = makeWorkspace(fixture)
  try {
    const report = await runScan(root, { keywords: 'alpha', contextLines: 0, maxLines: 20 })
    assert.match(report, /报告已按预算截断/)
  } finally {
    removeWorkspace(root)
  }
})

test('scan shows oversized lines with head, tail and keyword context in core and fallback', async () => {
  assert.equal(truncateLongLine('X'.repeat(500)), 'X'.repeat(500))
  assert.match(truncateLongLine('X'.repeat(501)), /中间省略/)
  const longLine = `const marker = "${'A'.repeat(45)}${'B'.repeat(200)}needle${'C'.repeat(200)}${'D'.repeat(45)}";`
  const root = makeWorkspace({ 'src/long.js': `${longLine}\n` })
  const prev = process.env.DEEP9999_SKILL_CORE
  try {
    for (const flag of [undefined, '0']) {
      if (flag === undefined) {
        delete process.env.DEEP9999_SKILL_CORE
      } else {
        process.env.DEEP9999_SKILL_CORE = flag
      }
      const report = await runScan(root, { keywords: 'needle', contextLines: 0 })
      assert.ok(report.includes(longLine.slice(0, 50)))
      assert.ok(report.includes(longLine.slice(-50)))
      assert.ok(report.includes(`${'B'.repeat(50)}needle${'C'.repeat(50)}`))
      assert.match(report, /中间省略 \d+ 字符/)
      assert.match(report, /read_long_line --path <file> --start <start> --end <end>/)
    }
  } finally {
    if (prev === undefined) {
      delete process.env.DEEP9999_SKILL_CORE
    } else {
      process.env.DEEP9999_SKILL_CORE = prev
    }
    removeWorkspace(root)
  }
})

test('scan uses configured auxiliary AI decision and validates JSON locally', async () => {
  const root = makeWorkspace({
    ...scanFixture(),
    '.deep9999-skill/config.json': JSON.stringify({
      auxAi: { baseUrl: 'http://placeholder', model: 'mock-model', apiKey: 'sk-test' }
    })
  })
  try {
    const mock = await startMockAux(() => '```json\n{"needScan": true, "keywords": ["beta"]}\n```')
    try {
      writeFileSync(
        join(root, '.deep9999-skill', 'config.json'),
        JSON.stringify({ auxAi: { baseUrl: mock.baseUrl, model: 'mock-model', apiKey: 'sk-test' } })
      )
      const report = await runScan(root, { query: '修改 beta 常量', contextLines: 0 })
      assert.match(report, /关键词：beta/)
      assert.match(report, /src\/b\.js[\s\S]*beta: r2 \| export const beta = 3/)
      assert.equal(mock.requests.length, 1)
      const request = mock.requests[0]
      assert.equal(request.url, '/v1/chat/completions')
      assert.equal(request.headers.authorization, 'Bearer sk-test')
      assert.equal(request.body.model, 'mock-model')
      const system = request.body.messages[0].content
      assert.match(system, /needScan/)
      assert.match(system, /keywords/)
      assert.match(request.body.messages[1].content, /修改 beta 常量/)

      const skip = await startMockAux(() => '{"needScan": false, "keywords": []}')
      try {
        writeFileSync(
          join(root, '.deep9999-skill', 'config.json'),
          JSON.stringify({ auxAi: { baseUrl: skip.baseUrl, model: 'mock-model' } })
        )
        const noScan = await runScan(root, { query: '只是聊聊' })
        assert.match(noScan, /辅助 AI 判断当前需求不需要本地扫描/)
      } finally {
        await skip.close()
      }

      const broken = await startMockAux(() => 'not valid json')
      try {
        writeFileSync(
          join(root, '.deep9999-skill', 'config.json'),
          JSON.stringify({ auxAi: { baseUrl: broken.baseUrl, model: 'mock-model' } })
        )
        await assert.rejects(() => runScan(root, { query: 'x' }), /输出格式不合法/)
      } finally {
        await broken.close()
      }
    } finally {
      await mock.close()
    }
  } finally {
    removeWorkspace(root)
  }
})

test('scan without aux config or keywords asks for config or keywords', async () => {
  const root = makeWorkspace(scanFixture())
  try {
    await assert.rejects(
      () => runScan(root, { query: '修改代码' }),
      /未配置辅助 AI/
    )
    await assert.rejects(
      () => runScan(root, { query: '修改代码' }),
      /scan --keywords/
    )
    await assert.rejects(
      () => runScan(root, { query: '修改代码' }),
      /一次性提取 1~10/
    )
  } finally {
    removeWorkspace(root)
  }
})

test('validateAuxDecision enforces the minimal schema', () => {
  assert.deepEqual(validateAuxDecision({ needScan: true, keywords: [' a ', 'a', 'b'] }), {
    needScan: true,
    keywords: ['a', 'b']
  })
  assert.throws(() => validateAuxDecision(null), /JSON 对象/)
  assert.throws(() => validateAuxDecision({ keywords: [] }), /needScan/)
  assert.throws(() => validateAuxDecision({ needScan: true, keywords: 'x' }), /字符串数组/)
  assert.throws(() => validateAuxDecision({ needScan: true, keywords: [1] }), /只能包含字符串/)
  assert.throws(() => validateAuxDecision({ needScan: true, keywords: [] }), /keywords 为空/)
  const manyKeywords = validateAuxDecision({
    needScan: true,
    keywords: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11']
  })
  assert.equal(manyKeywords.keywords.length, 11)
  const maxKeywords = validateAuxDecision({
    needScan: true,
    keywords: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']
  })
  assert.equal(maxKeywords.keywords.length, 10)
})

test('scan merges same-line keyword hits, clips hit lines, hides broad words from main area and shows single-line broad content', async () => {
  const manyLines = Array.from({ length: 61 }, (_, index) => `const genericWord${index} = genericWord`).join('\n')
  const root = makeWorkspace({
    'src/many.js': `${manyLines}\nconst needle = genericWord\n`,
    'src/single.js': 'const genericWord = 1\n',
    'src/both.js': `const needle = 1${'x'.repeat(160)}needle${'y'.repeat(160)}\n`
  })
  try {
    const report = await runScan(root, { keywords: 'needle,genericWord', contextLines: 0 })
    assert.match(report, /（共 \d+ 行 \/ ~\d+ tokens，未截断）$/)
    assert.match(report, /## 泛词命中/)
    assert.match(report, /src\/single\.js：r1（1 行） \| const genericWord = 1/)
    const mainPart = report.split('## 泛词命中')[0]
    assert.doesNotMatch(mainPart, /^\s+genericWord: r/m)
    assert.match(mainPart, /src\/both\.js \(\S+ · 命中1行\)[\s\S]*needle: r1 \| …?[^\n]*needle/)
    const clippedLine = mainPart.split('\n').find((line) => line.includes('needle: r1 |'))
    assert.ok(clippedLine.length <= 160, clippedLine)
    assert.match(clippedLine, /…/)
    const verbose = await runScan(root, { keywords: 'needle', contextLines: 0, verbose: true })
    assert.match(verbose, /忽略目录：/)
  } finally {
    removeWorkspace(root)
  }
})

test('scan fills source content for main-area single-line hits without code', () => {
  const root = makeWorkspace({
    'src/sample.js': [
      'const verifyToken = 1',
      'const LICENSE_VERIFY_URL = "url"',
      'const verifyNext = 2'
    ].join('\n')
  })
  try {
    const raw = [
      '关键词（2 个）：license 61 处（泛词，见单独区域）、verify 3 处',
      '',
      'src/sample.js (1KB · 3 行)',
      '  常量 VERIFY_URL [2,2]',
      '    license: L2 | const LICENSE_VERIFY_URL = "url"',
      '    verify: L2',
      '  函数 grouped [1,3]',
      '    verify: L1 | const verifyToken = 1',
      '    verify: L3 | const verifyNext = 2'
    ].join('\n')
    const report = formatCoreScanContent(raw, { root, keywords: ['license', 'verify'] })
    assert.match(report, /verify: r2 \| const LICENSE_VERIFY_URL = "url"/)
    assert.match(report, /verify: r1 \| const verifyToken = 1/)
    assert.match(report, /verify: r3 \| const verifyNext = 2/)
  } finally {
    removeWorkspace(root)
  }
})

test('scan merges multiple keywords hitting the same line into one line with code once', async () => {
  const root = makeWorkspace({
    'src/a.js': 'const alpha = beta + 1\nconst beta = 2\n',
    'src/b.js': 'const alpha = 3\n'
  })
  try {
    const report = await runScan(root, { keywords: 'alpha,beta', contextLines: 0 })
    assert.match(report, /alpha\+beta: r1 \| const alpha = beta \+ 1/)
    assert.equal((report.match(/const alpha = beta \+ 1/g) || []).length, 1)
  } finally {
    removeWorkspace(root)
  }
})
