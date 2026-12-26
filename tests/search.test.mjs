import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { runSearch } from '../scripts/lib/search.mjs'
import { makeWorkspace, removeWorkspace } from './helpers.mjs'

function searchFixture() {
  const lines = []
  for (let index = 1; index <= 15; index++) {
    lines.push(`const Alpha${index} = ${index}`)
  }
  return {
    'src/a.js': `// header\nconst alpha = 1\nconst x = Foo(42)\n`,
    'src/b.ts': `export const alpha = 2\nexport const ALPHA = 3\n`,
    'node_modules/pkg/index.js': 'const alpha = 9\n',
    'dist/app.js': 'const alpha = 8\n',
    'src/many.js': `${lines.join('\n')}\n`
  }
}

async function withCoreFlag(value, run) {
  const prev = process.env.DEEP9999_SKILL_CORE
  if (value === undefined) {
    delete process.env.DEEP9999_SKILL_CORE
  } else {
    process.env.DEEP9999_SKILL_CORE = value
  }
  try {
    return await run()
  } finally {
    if (prev === undefined) {
      delete process.env.DEEP9999_SKILL_CORE
    } else {
      process.env.DEEP9999_SKILL_CORE = prev
    }
  }
}

test('search reports tiered core scan and does not write read ledger', async () => {
  const root = makeWorkspace(searchFixture())
  try {
    const output = await runSearch(root, { keywords: 'alpha' })
    assert.match(output, /^关键词（\d+ 个）：alpha /)
    assert.doesNotMatch(output, /## 扫描结果/)
    assert.match(output, /L1 src\/a\.js \([^)]* · 命中\d+行\)/)
    assert.match(output, /alpha: r2 \| const alpha = 1/)
    assert.doesNotMatch(output, /range\[/)
    assert.match(output, /src\/b\.ts/)
    assert.match(output, /alpha: r2 \| export const ALPHA = 3/)
    assert.doesNotMatch(output, /node_modules/)
    assert.doesNotMatch(output, /dist\/app\.js/)
    assert.doesNotMatch(output, /共 \d+ 处命中/)
    assert.match(output, /（共 \d+ 行 \/ ~\d+ tokens，未截断）$/)
    assert.equal(existsSync(join(root, '.deep9999-skill', 'read-ledger.json')), false)
    assert.equal(existsSync(join(root, '.deep9999-skill', 'filters.json')), true)
  } finally {
    removeWorkspace(root)
  }
})

test('search supports case sensitive and regex', async () => {
  const root = makeWorkspace(searchFixture())
  try {
    const sensitive = await runSearch(root, { keywords: 'ALPHA', caseSensitive: true })
    assert.match(sensitive, /src\/b\.ts/)
    assert.match(sensitive, /ALPHA: r2 \| export const ALPHA = 3/)
    assert.doesNotMatch(sensitive, /src\/a\.js|src\/many\.js/)
    const regex = await runSearch(root, { keywords: 'Foo\\(\\d+\\)', regex: true })
    assert.match(regex, /src\/a\.js/)
    assert.match(regex, /r3 \| const x = Foo\(42\)/)
    const context = await runSearch(root, {
      keywords: 'Foo\\(\\d+\\)',
      regex: true,
      expand: 'context',
      contextLines: 1
    })
    assert.match(context, /src\/a\.js/)
    assert.match(context, /const alpha = 1/)
    assert.match(context, /const x = Foo\(42\)/)
  } finally {
    removeWorkspace(root)
  }
})

test('search path filter keeps workspace-relative paths and works on a single file', async () => {
  const root = makeWorkspace(searchFixture())
  try {
    const scoped = await runSearch(root, { keywords: 'alpha', path: 'src' })
    assert.match(scoped, /src\/a\.js/)
    assert.match(scoped, /src\/b\.ts/)
    assert.doesNotMatch(scoped, /node_modules|dist\/app\.js/)
    const single = await runSearch(root, { keywords: 'alpha', path: 'src/a.js' })
    assert.match(single, /src\/a\.js[\s\S]*alpha: r2 \| const alpha = 1/)
    assert.doesNotMatch(single, /src\/b\.ts/)
  } finally {
    removeWorkspace(root)
  }
})

test('search compresses dense hits and honors max-chars budget', async () => {
  const root = makeWorkspace(searchFixture())
  try {
    const auto = await runSearch(root, { keywords: 'Alpha', path: 'src/many.js' })
    assert.match(auto, /src\/many\.js/)
    assert.match(auto, /Alpha: r1-15/)
    assert.doesNotMatch(auto, /const Alpha1/)
    const hit = await runSearch(root, { keywords: 'Alpha', path: 'src/many.js', expand: 'hit' })
    assert.match(hit, /Alpha: r1-15/)
    assert.doesNotMatch(hit, /const Alpha1/)
    const limited = await runSearch(root, {
      keywords: 'Alpha',
      path: 'src/many.js',
      expand: 'context',
      contextLines: 1,
      maxChars: 256
    })
    assert.doesNotMatch(limited, /结果已按预算截断/)
  } finally {
    removeWorkspace(root)
  }
})

test('search falls back to built-in renderer when core is disabled', async () => {
  const root = makeWorkspace(searchFixture())
  try {
    const fallback = await withCoreFlag('0', () => runSearch(root, { keywords: 'alpha' }))
    assert.match(fallback, /src\/a\.js:r2:7 \| const alpha = 1/)
    assert.match(fallback, /src\/b\.ts:r1:14/)
    assert.doesNotMatch(fallback, /共 \d+ 处命中/)
    const maxHits = await withCoreFlag('0', () =>
      runSearch(root, { keywords: 'Alpha', maxHits: 2, path: 'src/many.js' })
    )
    assert.doesNotMatch(maxHits, /共 \d+ 处命中|结果已按预算截断/)
  } finally {
    removeWorkspace(root)
  }
})

test('search shows oversized lines with head, tail and keyword context in core and fallback', async () => {
  const longLine = `const marker = "${'A'.repeat(50)}needle${'B'.repeat(2100)}TAIL${'Z'.repeat(50)}";`
  const root = makeWorkspace({ 'src/long.js': `${longLine}\n` })
  try {
    for (const flag of [undefined, '0']) {
      const output = await withCoreFlag(flag, () => runSearch(root, { keywords: 'needle' }))
      assert.ok(output.includes(longLine.slice(0, 50)))
      assert.ok(output.includes(longLine.slice(-50)))
      assert.ok(output.includes(`${'A'.repeat(50)}needle${'B'.repeat(50)}`))
      assert.ok(output.includes(`）…${longLine.slice(-50)}`))
      assert.doesNotMatch(output, /start=|end=/)
      assert.match(output, /中间省略 \d+ 字符/)
      assert.doesNotMatch(output, /read_long_line --path <file>/)
      assert.doesNotMatch(output, /needleB{51}/)
    }
  } finally {
    removeWorkspace(root)
  }
})

test('search rejects invalid regex', async () => {
  const root = makeWorkspace(searchFixture())
  try {
    await assert.rejects(() => runSearch(root, { keywords: '(', regex: true }), /正则不合法/)
  } finally {
    removeWorkspace(root)
  }
})

test('search symbol chain shows [s,e] without range prefix', async () => {
  const root = makeWorkspace({
    'src/chain.js': 'const LIMIT = 10\nexport function useLimit() {\n  return LIMIT + 1\n}\n'
  })
  try {
    const output = await runSearch(root, { keywords: 'LIMIT' })
    assert.match(output, /常量 LIMIT \[1,1\]/)
    assert.match(output, /函数 useLimit \[2,4\]/)
    assert.doesNotMatch(output, /range\[/)
  } finally {
    removeWorkspace(root)
  }
})

test('search merges same-line hits and clips overly long hit lines', async () => {
  const longLine = `const alpha = beta${'x'.repeat(200)}alpha${'y'.repeat(200)}`
  const root = makeWorkspace({
    'src/mix.js': `${longLine}\n`
  })
  try {
    const output = await runSearch(root, { keywords: 'alpha,beta' })
    assert.match(output, /alpha\+beta: r1 \| /)
    assert.equal((output.match(/alpha\+beta: r1/g) || []).length, 1)
    const codeLine = output.split('\n').find((line) => line.includes('alpha+beta: r1'))
    assert.ok(codeLine.length < 180, codeLine)
    assert.match(codeLine, /…/)
    assert.match(codeLine, /alpha/)
  } finally {
    removeWorkspace(root)
  }
})
