import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { loadLedger } from '../scripts/lib/ledger.mjs'
import { resolveSymbolRef } from '../scripts/lib/outline.mjs'
import { runRead, runReadLongLine, runReadPlan } from '../scripts/lib/read.mjs'
import { makeWorkspace, removeWorkspace } from './helpers.mjs'

const SAMPLE_JS = `import { x } from './x.js'

export function foo() {
  const a = 1
  return a
}

export class Bar {
  method() {
    return 2
  }
}
`

const SAMPLE_PY = `class Demo:
    def method(self):
        return 1

def top():
    return 2
`

const SAMPLE_TS = `export function hi() {
  return 1
}
`

test('read outline and skeleton for JS uses built-in Tree-sitter and range marks', async () => {
  const root = makeWorkspace({ 'src/sample.js': SAMPLE_JS })
  try {
    const outline = await runRead(root, { path: 'src/sample.js', outline: true })
    assert.match(outline, /L1 src\/sample\.js（共 12 行；骨架来源：tree-sitter）/)
    assert.match(outline, /L2 函数 foo \[3,6\]/)
    assert.match(outline, /L2 类 Bar \[8,12\]/)
    assert.match(outline, /L3 方法 method \[9,11\]/)

    const skeleton = await runRead(root, { path: 'src/sample.js', skeleton: true })
    assert.match(skeleton, /L1 src\/sample\.js（共 12 行；骨架来源：tree-sitter）/)
    assert.match(skeleton, /导入：\n {2}import \{ x \} from '\.\/x\.js'/)
    assert.match(skeleton, /L2 函数 foo \[3,6\]/)
    assert.equal(existsSync(join(root, '.deep9999-skill', 'read-ledger.json')), false)
  } finally {
    removeWorkspace(root)
  }
})

test('read skips read ledger by default and supports opt-in via DEEP9999_SKILL_READ_LEDGER=1', async () => {
  const root = makeWorkspace({ 'src/sample.js': SAMPLE_JS })
  const prev = process.env.DEEP9999_SKILL_READ_LEDGER
  try {
    delete process.env.DEEP9999_SKILL_READ_LEDGER
    const first = await runRead(root, { path: 'src/sample.js', symbol: 'foo' })
    assert.match(first, /文件：src\/sample\.js range\[3,6\]/)
    const second = await runRead(root, { path: 'src/sample.js', symbol: 'foo' })
    assert.match(second, /文件：src\/sample\.js range\[3,6\]/)
    assert.doesNotMatch(second, /该内容已在上文/)
    const outline = await runRead(root, { path: 'src/sample.js', outline: true })
    const outlineAgain = await runRead(root, { path: 'src/sample.js', outline: true })
    assert.match(outline, /骨架/)
    assert.match(outlineAgain, /骨架/)
    assert.equal(existsSync(join(root, '.deep9999-skill', 'read-ledger.json')), false)

    process.env.DEEP9999_SKILL_READ_LEDGER = '1'
    const enabledFirst = await runRead(root, { path: 'src/sample.js', symbol: 'foo' })
    assert.match(enabledFirst, /文件：src\/sample\.js range\[3,6\]/)
    const enabledSecond = await runRead(root, { path: 'src/sample.js', symbol: 'foo' })
    assert.match(enabledSecond, /该内容已在上文（文件未改动），不重复上传/)
    assert.equal(existsSync(join(root, '.deep9999-skill', 'read-ledger.json')), true)
  } finally {
    if (prev === undefined) {
      delete process.env.DEEP9999_SKILL_READ_LEDGER
    } else {
      process.env.DEEP9999_SKILL_READ_LEDGER = prev
    }
    removeWorkspace(root)
  }
})

test('read symbol returns exact range block and deduplicates unchanged content', async () => {
  const root = makeWorkspace({ 'src/sample.js': SAMPLE_JS })
  const prev = process.env.DEEP9999_SKILL_READ_LEDGER
  process.env.DEEP9999_SKILL_READ_LEDGER = '1'
  try {
    const first = await runRead(root, { path: 'src/sample.js', symbol: 'foo' })
    assert.match(first, /文件：src\/sample\.js range\[3,6\]（共 12 行；符号：foo；本次 4 行 \/ \d+ 字符）/)
    assert.match(first, /^3 \| export function foo\(\) \{$/m)
    assert.match(first, /^6 \| \}$/m)

    const second = await runRead(root, { path: 'src/sample.js', symbol: 'foo' })
    assert.match(second, /该内容已在上文（文件未改动），不重复上传/)
    assert.match(second, /- src\/sample\.js \[3,6\]/)

    const fresh = await runRead(root, { path: 'src/sample.js', symbol: 'foo', fresh: true })
    assert.match(fresh, /^3 \| export function foo\(\) \{$/m)

    const nested = await runRead(root, { path: 'src/sample.js', symbol: 'Bar › method' })
    assert.match(nested, /range\[9,11\]（.*符号：Bar › method/)
    assert.match(nested, /^9 \| {3}method\(\) \{$/m)

    const ledger = loadLedger(root)
    assert.equal(ledger.files['src/sample.js'].hash.length, 64)
    assert.ok(ledger.files['src/sample.js'].ranges.length >= 2)
  } finally {
    if (prev === undefined) {
      delete process.env.DEEP9999_SKILL_READ_LEDGER
    } else {
      process.env.DEEP9999_SKILL_READ_LEDGER = prev
    }
    removeWorkspace(root)
  }
})

test('read --symbol tolerates scan/search labels, range suffixes, candidate lines and read headers', async () => {
  const root = makeWorkspace({ 'src/sample.js': SAMPLE_JS })
  try {
    const fooRefs = [
      'foo',
      '函数 foo',
      '函数 foo [3,6]',
      'foo [3,6]',
      '- foo [3,6]',
      'function foo [3,6]。',
      '文件：src/sample.js range[3,6]（共 12 行；符号：foo；本次 4 行 / 64 字符）'
    ]
    for (const symbol of fooRefs) {
      const out = await runRead(root, { path: 'src/sample.js', symbol })
      assert.match(out, /文件：src\/sample\.js range\[3,6\]（共 12 行；符号：foo/, symbol)
    }

    const methodRefs = [
      '方法 Bar › method',
      '方法 Bar › method [9,11]',
      'Bar › method [9,11]',
      'Bar.method',
      'Bar > method',
      'Bar->method'
    ]
    for (const symbol of methodRefs) {
      const out = await runRead(root, { path: 'src/sample.js', symbol })
      assert.match(out, /文件：src\/sample\.js range\[9,11\]（.*符号：Bar › method/, symbol)
    }

    const classOut = await runRead(root, { path: 'src/sample.js', symbol: '类 Bar [8,12]' })
    assert.match(classOut, /文件：src\/sample\.js range\[8,12\]（.*符号：Bar/)

    const wrongLabel = await runRead(root, { path: 'src/sample.js', symbol: '类 foo' })
    assert.match(wrongLabel, /文件：src\/sample\.js range\[3,6\]（.*符号：foo/)

    const quotedWhole = await runRead(root, { path: 'src/sample.js', symbol: '"$file$"' })
    assert.match(quotedWhole, /文件：src\/sample\.js range\[1,12\]/)

    // 双引号 "$file$" 被 shell 展开后的常见变形，应回退为整读。
    for (const mangled of ['$', '$file', 'file$']) {
      const out = await runRead(root, { path: 'src/sample.js', symbol: mangled })
      assert.match(out, /文件：src\/sample\.js range\[1,12\]/, mangled)
    }

    await assert.rejects(
      () => runRead(root, { path: 'src/sample.js', symbol: '函数 missing [99,100]' }),
      (error) => {
        assert.match(error.message, /未找到符号「函数 missing \[99,100\]」/)
        assert.match(error.message, /可用符号：[\s\S]*foo \[3,6\]/)
        return true
      }
    )
  } finally {
    removeWorkspace(root)
  }
})

test('read --symbol missing falls back to keyword snippet with 1 context line', async () => {
  const root = makeWorkspace({ 'src/sample.js': '// head\n// TODO USAGE here\n// tail\n' })
  try {
    await assert.rejects(
      () => runRead(root, { path: 'src/sample.js', symbol: 'USAGE' }),
      (error) => {
        assert.match(error.message, /按关键字「USAGE」检索到的内容（上下各 1 行）：/)
        assert.match(error.message, /r1 \| \/\/ head/)
        assert.match(error.message, /r2 \| \/\/ TODO USAGE here/)
        assert.match(error.message, /r3 \| \/\/ tail/)
        return true
      }
    )
  } finally {
    removeWorkspace(root)
  }
})

test('read --symbol supports comma-separated multiple symbols', async () => {
  const root = makeWorkspace({ 'src/sample.js': SAMPLE_JS })
  try {
    const multi = await runRead(root, { path: 'src/sample.js', symbol: 'foo, Bar › method' })
    assert.match(multi, /文件：src\/sample\.js range\[3,6\]（共 12 行；符号：foo；/)
    assert.match(multi, /文件：src\/sample\.js range\[9,11\]（.*符号：Bar › method/)
    assert.ok(multi.indexOf('range[3,6]') < multi.indexOf('range[9,11]'))
    assert.match(multi, /^3 \| export function foo\(\) \{$/m)
    assert.match(multi, /^9 \| {3}method\(\) \{$/m)

    const labeled = await runRead(root, {
      path: 'src/sample.js',
      symbol: '函数 foo [3,6]，方法 Bar › method [9,11]'
    })
    assert.match(labeled, /range\[3,6\]（.*符号：foo/)
    assert.match(labeled, /range\[9,11\]（.*符号：Bar › method/)

    const overlapping = await runRead(root, { path: 'src/sample.js', symbol: 'Bar, Bar › method' })
    assert.match(overlapping, /range\[8,12\]（.*符号：Bar, Bar › method/)
    assert.equal(overlapping.match(/^9 \| /gm)?.length, 1)

    const whole = await runRead(root, { path: 'src/sample.js', symbol: 'foo, $file$' })
    assert.match(whole, /range\[1,12\]（共 12 行/)

    const intersected = await runRead(root, {
      path: 'src/sample.js',
      symbol: 'foo[4,6], Bar › method[9,10]'
    })
    assert.match(intersected, /range\[4,6\]（.*符号：foo\[4,6\]/)
    assert.match(intersected, /range\[9,10\]（.*符号：Bar › method\[9,10\]/)
    assert.doesNotMatch(intersected, /^8 \| /m)

    await assert.rejects(
      () => runRead(root, { path: 'src/sample.js', symbol: 'foo, missing' }),
      /未找到符号「missing」/
    )
  } finally {
    removeWorkspace(root)
  }
})

test('read --symbol attached range slices symbol to absolute lines', async () => {
  const root = makeWorkspace({ 'src/sample.js': SAMPLE_JS })
  try {
    const sliced = await runRead(root, { path: 'src/sample.js', symbol: 'foo, Bar › method[9,10]' })
    assert.match(sliced, /range\[3,6\]（.*符号：foo/)
    assert.match(sliced, /range\[9,10\]（.*符号：Bar › method\[9,10\]/)
    assert.doesNotMatch(sliced, /^11 \| /m)

    const hyphen = await runRead(root, { path: 'src/sample.js', symbol: 'Bar › method[9-10]' })
    assert.match(hyphen, /range\[9,10\]（.*符号：Bar › method\[9-10\]/)

    const wholeSlice = await runRead(root, { path: 'src/sample.js', symbol: '$file$[3-5]' })
    assert.match(wholeSlice, /range\[3,5\]（.*符号：\$file\$\[3-5\]/)
    assert.doesNotMatch(wholeSlice, /^6 \| /m)

    const mangledSlice = await runRead(root, { path: 'src/sample.js', symbol: '$[3,5]' })
    assert.match(mangledSlice, /range\[3,5\]/)

    const clamped = await runRead(root, { path: 'src/sample.js', symbol: '$file$[10,20]' })
    assert.match(clamped, /警告：范围「\[10,20\]」超出文件（共 12 行），已截断为 \[10,12\]/)
    assert.match(clamped, /range\[10,12\]/)


    await assert.rejects(
      () => runRead(root, { path: 'src/sample.js', symbol: 'foo[9,10]' }),
      /符号「foo」\[3,6\] 与指定范围 \[9,10\] 无交集/
    )
    await assert.rejects(
      () => runRead(root, { path: 'src/sample.js', symbol: 'foo[10,5]' }),
      /range 不合法：foo\[10,5\]/
    )
  } finally {
    removeWorkspace(root)
  }
})

test('read --symbol multiple symbols respect ledger and budget', async () => {
  const root = makeWorkspace({ 'src/sample.js': SAMPLE_JS })
  const prev = process.env.DEEP9999_SKILL_READ_LEDGER
  process.env.DEEP9999_SKILL_READ_LEDGER = '1'
  try {
    const first = await runRead(root, { path: 'src/sample.js', symbol: 'foo, Bar › method' })
    assert.match(first, /range\[3,6\]（.*符号：foo/)
    assert.match(first, /range\[9,11\]（.*符号：Bar › method/)

    const second = await runRead(root, { path: 'src/sample.js', symbol: 'foo, Bar › method' })
    assert.match(second, /该内容已在上文（文件未改动），不重复上传/)
    assert.match(second, /- src\/sample\.js \[3,6\]/)
    assert.match(second, /- src\/sample\.js \[9,11\]/)

    const degraded = await runRead(root, {
      path: 'src/sample.js',
      symbol: 'foo, Bar › method',
      maxLines: 3,
      fresh: true
    })
    assert.match(degraded, /正文未上传：请求 7 行/)
    assert.match(degraded, /请按更小范围或更具体的 --symbol 读取/)
    assert.match(degraded, /骨架来源：/)
  } finally {
    if (prev === undefined) {
      delete process.env.DEEP9999_SKILL_READ_LEDGER
    } else {
      process.env.DEEP9999_SKILL_READ_LEDGER = prev
    }
    removeWorkspace(root)
  }
})

test('resolveSymbolRef uses kind label to disambiguate duplicate names and falls back to pure path', () => {
  const tree = {
    totalLines: 10,
    flat: [
      { kind: 'function', name: 'foo', path: 'foo', start: 1, end: 5 },
      { kind: 'field', name: 'foo', path: 'foo', start: 7, end: 8 },
      { kind: 'class', name: 'Bar', path: 'Bar', start: 1, end: 10 }
    ]
  }
  const byField = resolveSymbolRef(tree, '常量 foo [7,8]')
  assert.equal(byField.ok, true)
  assert.equal(byField.node.kind, 'field')
  assert.deepEqual(byField.range, { start: 7, end: 8 })

  const byClass = resolveSymbolRef(tree, '类 Bar')
  assert.equal(byClass.ok, true)
  assert.equal(byClass.node.kind, 'class')
  assert.deepEqual(byClass.range, { start: 1, end: 10 })

  const ambiguous = resolveSymbolRef(tree, '章节 foo')
  assert.equal(ambiguous.ok, false)
  assert.match(ambiguous.error, /匹配到 2 个候选/)

  const ambiguousPlain = resolveSymbolRef(tree, 'foo')
  assert.equal(ambiguousPlain.ok, false)
  assert.match(ambiguousPlain.error, /匹配到 2 个候选/)
})


test('read rejects invalid mode combinations and missing mode', async () => {
  const root = makeWorkspace({ 'src/sample.js': SAMPLE_JS })
  try {
    await assert.rejects(() => runRead(root, { path: 'src/sample.js' }), /需要指定/)
    await assert.rejects(
      () => runRead(root, { path: 'src/sample.js', outline: true, skeleton: true }),
      /不能同时使用/
    )
    await assert.rejects(
      () => runRead(root, { path: 'src/sample.js', whole: true, outline: true }),
      /不能与/
    )
  } finally {
    removeWorkspace(root)
  }
})

test('read budget degrades whole/symbol to outline', async () => {
  const lines = Array.from({ length: 30 }, (_, index) => `const line${index + 1} = ${index + 1}`)
  const root = makeWorkspace({ 'src/big.js': `${lines.join('\n')}\n` })
  try {
    const degraded = await runRead(root, { path: 'src/big.js', whole: true, maxLines: 10 })
    assert.match(degraded, /正文未上传：请求 30 行/)
    assert.match(degraded, /请按更小范围或更具体的 --symbol 读取/)
    assert.match(degraded, /L1 src\/big\.js（共 30 行；骨架来源：tree-sitter）/)

    const symbolDegraded = await runRead(root, {
      path: 'src/big.js',
      symbol: '$file$[1,30]',
      maxLines: 10
    })
    assert.match(symbolDegraded, /正文未上传：请求 30 行/)
    assert.match(symbolDegraded, /L1 src\/big\.js（共 30 行；骨架来源：tree-sitter）/)
  } finally {
    removeWorkspace(root)
  }
})

test('read long lines show first/last 50 chars, stay within budget, and read_long_line returns full lines', async () => {
  const longLine = `${'A'.repeat(50)}${'M'.repeat(2200)}${'Z'.repeat(50)}`
  const rawLine = `  "prompt": "${longLine}",`
  const root = makeWorkspace({ 'src/long.json': `{\n${rawLine}\n  "ok": true\n}\n` })
  try {
    const omitted = rawLine.length - 100
    const head = rawLine.slice(0, 50)
    const tail = rawLine.slice(-50)
    const shown = await runRead(root, {
      path: 'src/long.json',
      symbol: '$file$[1,4]',
      maxChars: 8000
    })
    assert.ok(shown.includes(`${head}…（中间省略 ${omitted} 字符）…${tail}`))
    assert.doesNotMatch(shown, /start=|end=/)
    assert.doesNotMatch(shown, /M{10}/)
    assert.match(shown, /提示：1 行超长行已截断/)
    assert.match(shown, /read_long_line --path src\/long\.json --start <start> --end <end>/)

    const full = await runReadLongLine(root, {
      path: 'src/long.json',
      start: head,
      end: tail
    })
    assert.ok(full.includes(rawLine))
    assert.doesNotMatch(full, /中间省略/)
    assert.match(full, new RegExp(`完整行；本次 1 行 \\/ ${rawLine.length} 字符`))

    await assert.rejects(
      () => runReadLongLine(root, { path: 'src/long.json' }),
      /read_long_line 需要指定 --start 和 --end/
    )
    await assert.rejects(
      () => runReadLongLine(root, { path: 'src/long.json', start: 'nope-start', end: 'nope-end' }),
      /未找到匹配 start \+ 省略内容 \+ end 的超长行/
    )
  } finally {
    removeWorkspace(root)
  }
})

test('read budget degrades wide content to outline', async () => {
  const lines = Array.from({ length: 6 }, () => 'x'.repeat(300))
  const root = makeWorkspace({ 'src/wide.js': `${lines.join('\n')}\n` })
  try {
    const degraded = await runRead(root, { path: 'src/wide.js', whole: true, maxChars: 400 })
    assert.match(degraded, /正文未上传：请求 6 行 \/ 1800 字符/)
    assert.match(degraded, /请按更小范围或更具体的 --symbol 读取/)
    assert.match(degraded, /骨架来源：/)
  } finally {
    removeWorkspace(root)
  }
})

test('read python outline works without a compiler', async () => {
  const root = makeWorkspace({ 'src/demo.py': SAMPLE_PY })
  try {
    const outline = await runRead(root, { path: 'src/demo.py', outline: true })
    assert.match(outline, /L2 类 Demo \[1,3\]/)
    assert.match(outline, /L3 函数 method \[2,3\]/)
    assert.match(outline, /L2 函数 top \[5,6\]/)
  } finally {
    removeWorkspace(root)
  }
})

test('TS read uses built-in Tree-sitter without a compiler', async () => {
  const root = makeWorkspace({ 'src/x.ts': SAMPLE_TS })
  try {
    const outline = await runRead(root, { path: 'src/x.ts', outline: true })
    assert.match(outline, /骨架来源：tree-sitter/)
    assert.match(outline, /L2 函数 hi \[1,3\]/)
  } finally {
    removeWorkspace(root)
  }
})

test('read outline keeps minimal units and drills only into units over 150 lines', async () => {
  const small = ['export function small() {', '  const local = 1', '  return local', '}', ''].join('\n')
  const bigLines = ['export function big() {']
  for (let index = 0; index < 152; index++) {
    bigLines.push(`  const marker${index} = ${index}`)
  }
  bigLines.push('  return marker151', '}', '')
  const root = makeWorkspace({ 'src/scope.js': `${small}\n${bigLines.join('\n')}` })
  try {
    const outline = await runRead(root, { path: 'src/scope.js', outline: true })
    assert.match(outline, /L2 函数 small \[1,4\]/)
    assert.doesNotMatch(outline, /small › local/)
    assert.match(outline, /L2 函数 big \[6,160\]/)
    assert.match(outline, /L3 常量 marker0 \[7,7\]/)
  } finally {
    removeWorkspace(root)
  }
})


test('read keeps subset when 140-line symbol has 50-line request', async () => {
  const lines = ['function Wide() {']
  for (let index = 0; index < 138; index++) {
    lines.push(`  const v${index} = ${index}`)
  }
  lines.push('}', '')
  const root = makeWorkspace({ 'src/expand.js': lines.join('\n') })
  try {
    const partial = await runRead(root, { path: 'src/expand.js', symbol: '$file$[10,59]' })
    assert.match(partial, /文件：src\/expand\.js range\[10,59\]/)
    assert.doesNotMatch(partial, /^1 \| function Wide\(\) \{$/m)
  } finally {
    removeWorkspace(root)
  }
})

test('read --plan batch reads multiple files and symbols in one call', async () => {
  const root = makeWorkspace({
    'src/sample.js': SAMPLE_JS,
    'src/demo.py': SAMPLE_PY
  })
  try {
    const plan = JSON.stringify([
      { path: 'src/sample.js', symbol: 'foo' },
      { path: 'src/demo.py', symbol: 'top' }
    ])
    const result = await runReadPlan(root, { plan })
    assert.equal(result.exitCode, 0)
    assert.match(result.output, /文件：src\/sample\.js range\[3,6\]/)
    assert.match(result.output, /文件：src\/demo\.py range\[5,6\]/)
    assert.match(result.output, /return 2/)

    const partial = await runReadPlan(root, {
      plan: JSON.stringify([
        { path: 'src/missing.js', symbol: '$file$' },
        { path: 'src/sample.js', symbols: ['foo', 'Bar › method'] }
      ])
    })
    assert.equal(partial.exitCode, 1)
    assert.match(partial.output, /错误（#1 src\/missing\.js）：/)
    assert.match(partial.output, /文件：src\/sample\.js range\[3,6\]/)
    const planFile = join(root, 'src', 'read-plan.json')
    await import('node:fs').then(({ writeFileSync }) =>
      writeFileSync(planFile, JSON.stringify([{ path: 'src/sample.js', symbol: 'foo' }]))
    )
    const fromFile = await runReadPlan(root, { plan: 'src/read-plan.json' })
    assert.equal(fromFile.exitCode, 0)
    assert.match(fromFile.output, /文件：src\/sample\.js range\[3,6\]/)
  } finally {
    removeWorkspace(root)
  }
})

test('read --outline with --symbol renders focused tree with range lines in place', async () => {
  const root = makeWorkspace({ 'src/sample.js': SAMPLE_JS })
  try {
    const out = await runRead(root, {
      path: 'src/sample.js',
      outline: true,
      symbol: '$file$[1,2],method'
    })
    assert.match(out, /焦点：range\[1,2\], range\[9,11\]/)
    assert.ok(out.indexOf('r1 | import { x }') < out.indexOf('L2 函数 foo [3,6]'))
    assert.match(out, /r2 \|\s*\nL2 函数 foo \[3,6\]/)
    assert.doesNotMatch(out, /^\s*4 \|/m)
    assert.match(out, /L2 类 Bar \[8,12\]\nL3 方法 method \[9,11\]\n {4}r9 \|   method\(\) \{\n {4}r10 \|     return 2/)
  } finally {
    removeWorkspace(root)
  }
})

test('read --skeleton with --symbol collapses unrequested nodes with signature', async () => {
  const root = makeWorkspace({ 'src/sample.js': SAMPLE_JS })
  try {
    const out = await runRead(root, { path: 'src/sample.js', skeleton: true, symbol: 'foo' })
    assert.match(out, /L2 函数 foo \[3,6\]\n {2}r3 \| export function foo\(\) \{/)
    assert.match(out, /L2 类 Bar \[8,12\]\n {2}export class Bar \{\n {2}\.\.\./)
    assert.match(out, /L3 方法 method \[9,11\]\n {4}method\(\) \{\n {4}\.\.\./)
    assert.doesNotMatch(out, /10 \|/)
  } finally {
    removeWorkspace(root)
  }
})

test('read focused tree respects budget, ledger dedup and $files typo', async () => {
  const root = makeWorkspace({ 'src/sample.js': SAMPLE_JS })
  const prev = process.env.DEEP9999_SKILL_READ_LEDGER
  try {
    const degraded = await runRead(root, {
      path: 'src/sample.js',
      outline: true,
      symbol: 'foo,Bar',
      maxLines: 3
    })
    assert.match(degraded, /正文未上传：请求 9 行.*超出预算 3 行/)
    assert.match(degraded, /L2 函数 foo \[3,6\]/)

    delete process.env.DEEP9999_SKILL_READ_LEDGER
    const typo = await runRead(root, {
      path: 'src/sample.js',
      outline: true,
      symbol: '$files[1,2],foo'
    })
    assert.match(typo, /焦点：range\[1,6\]/)
    assert.match(typo, /1 \| import \{ x \}/)
    assert.match(typo, /3 \| export function foo\(\) \{/)

    process.env.DEEP9999_SKILL_READ_LEDGER = '1'
    const first = await runRead(root, { path: 'src/sample.js', outline: true, symbol: 'foo' })
    assert.match(first, /3 \| export function foo\(\) \{/)
    const second = await runRead(root, { path: 'src/sample.js', outline: true, symbol: 'foo' })
    assert.match(second, /该内容已在上文（文件未改动），不重复上传/)
    const fresh = await runRead(root, { path: 'src/sample.js', outline: true, symbol: 'foo', fresh: true })
    assert.match(fresh, /3 \| export function foo\(\) \{/)
  } finally {
    if (prev === undefined) delete process.env.DEEP9999_SKILL_READ_LEDGER
    else process.env.DEEP9999_SKILL_READ_LEDGER = prev
    removeWorkspace(root)
  }
})

test('read whole-file ref keeps following symbols in --symbol', async () => {
  const root = makeWorkspace({ 'src/sample.js': SAMPLE_JS })
  try {
    const out = await runRead(root, { path: 'src/sample.js', symbol: '$file$[1,2],foo' })
    assert.match(out, /range\[1,6\]/)
    assert.match(out, /符号：\$file\$\[1,2\], foo/)
    assert.match(out, /1 \| import \{ x \}/)
    assert.match(out, /3 \| export function foo\(\) \{/)
  } finally {
    removeWorkspace(root)
  }
})

test('read --line reads smallest symbol at line with expand intersection and caller chain', async () => {
  const root = makeWorkspace({
    'src/a.js': SAMPLE_JS,
    'src/use.js': "import { foo } from './a.js'\nexport function caller() {\n  return foo()\n}\n"
  })
  try {
    const single = await runRead(root, { path: 'src/a.js', line: 4 })
    assert.match(single, /^src\/a\.js foo\[4,4\]（共 12 行；本次 1 行 \/ \d+ 字符）$/m)
    assert.match(single, /^4 \|   const a = 1$/m)
    assert.match(single, /调用方:\n      src\/use\.js caller\[2,4\]\n        3 \| {3}return foo\(\)/)
    assert.doesNotMatch(single, /src\/a\.js foo\[4,4\] ->/)

    const expanded = await runRead(root, { path: 'src/a.js', line: 4, expand: 2 })
    assert.match(expanded, /^src\/a\.js foo\[3,6\]（/)
    assert.match(expanded, /^3 \| export function foo\(\) \{$/m)
    assert.match(expanded, /^6 \| \}$/m)

    const clamped = await runRead(root, { path: 'src/a.js', line: 10, expand: 5 })
    assert.match(clamped, /^src\/a\.js Bar › method\[9,11\]（/)

    const noChain = await runRead(root, { path: 'src/a.js', line: 4, chain: false })
    assert.doesNotMatch(noChain, /调用方/)
    assert.match(noChain, /^4 \|   const a = 1$/m)

    const outside = await runRead(root, { path: 'src/a.js', line: 1 })
    assert.match(outside, /^src\/a\.js \$file\$\[1,1\]（/)
    assert.match(outside, /调用方:目标行不在任何符号内/)

    await assert.rejects(() => runRead(root, { path: 'src/a.js', line: 99 }), /--line 99 超出文件范围/)
    await assert.rejects(
      () => runRead(root, { path: 'src/a.js', line: 4, symbol: 'foo' }),
      /--line 不能与/
    )
  } finally {
    removeWorkspace(root)
  }
})

test('read --line accepts line arrays (comma/JSON/repeated) and merges adjacent ranges', async () => {
  const root = makeWorkspace({
    'src/a.js': SAMPLE_JS,
    'src/use.js': "import { foo } from './a.js'\nexport function caller() {\n  return foo()\n}\n"
  })
  try {
    const multi = await runRead(root, { path: 'src/a.js', line: '8,4', chain: false })
    assert.match(multi, /^src\/a\.js foo\[4,4\]（/m)
    assert.match(multi, /^src\/a\.js Bar\[8,8\]（/m)
    assert.doesNotMatch(multi, /调用方/)

    const merged = await runRead(root, { path: 'src/a.js', line: [9, 10], expand: 0, chain: false })
    assert.match(merged, /^src\/a\.js Bar › method\[9,10\]（/m)
    assert.match(merged, /^9 \|   method\(\) \{$/m)

    const jsonArray = await runRead(root, { path: 'src/a.js', line: '[4,11]' })
    assert.match(jsonArray, /^src\/a\.js foo\[4,4\]（/m)
    assert.match(jsonArray, /^src\/a\.js Bar › method\[11,11\]（/m)
    assert.match(jsonArray, /调用方:\n      src\/use\.js caller\[2,4\]/)
    assert.match(jsonArray, /调用方:未找到调用方/)
    assert.ok(jsonArray.indexOf('调用方:') < jsonArray.indexOf('src/a.js Bar › method[11,11]'))

    await assert.rejects(() => runRead(root, { path: 'src/a.js', line: '4,99' }), /--line 99 超出文件范围/)
    await assert.rejects(() => runRead(root, { path: 'src/a.js', line: '4,abc' }), /不是合法行号/)
  } finally {
    removeWorkspace(root)
  }
})

test('read --line accepts ranges (a-b / a..b / a~b), merges them and clamps to file end', async () => {
  const mdLines = Array.from({ length: 40 }, (_, index) => `第 ${index + 1} 行`).join('\n')
  const root = makeWorkspace({
    'src/a.js': SAMPLE_JS,
    'docs/guide.md': mdLines
  })
  try {
    const range = await runRead(root, { path: 'docs/guide.md', line: '30-32', chain: false })
    assert.match(range, /^docs\/guide\.md \$file\$\[30,32\]（共 40 行；本次 3 行 \/ \d+ 字符）$/m)
    assert.match(range, /^30 \| 第 30 行$/m)
    assert.match(range, /^32 \| 第 32 行$/m)

    const dots = await runRead(root, { path: 'docs/guide.md', line: '5..6', chain: false })
    assert.match(dots, /^docs\/guide\.md \$file\$\[5,6\]（共 40 行；本次 2 行 \/ \d+ 字符）$/m)

    const tilde = await runRead(root, { path: 'docs/guide.md', line: '8~9', chain: false })
    assert.match(tilde, /^docs\/guide\.md \$file\$\[8,9\]（共 40 行；本次 2 行 \/ \d+ 字符）$/m)

    const mixed = await runRead(root, { path: 'src/a.js', line: '4,9-10', expand: 0, chain: false })
    assert.match(mixed, /^src\/a\.js foo\[4,4\]（/m)
    assert.match(mixed, /^src\/a\.js Bar › method\[9,10\]（/m)

    const clamped = await runRead(root, { path: 'docs/guide.md', line: '38-99', chain: false })
    assert.match(clamped, /^docs\/guide\.md \$file\$\[38,40\]（共 40 行；本次 3 行 \/ \d+ 字符）$/m)

    await assert.rejects(() => runRead(root, { path: 'docs/guide.md', line: '41-50' }), /--line 41-50 超出文件范围/)
    await assert.rejects(() => runRead(root, { path: 'docs/guide.md', line: '3-' }), /不是合法行号/)
  } finally {
    removeWorkspace(root)
  }
})

test('read --symbol outputs call chain by default and ignores --chain in other modes', async () => {
  const root = makeWorkspace({
    'src/a.js': SAMPLE_JS,
    'src/use.js':
      "import { foo } from './a.js'\nexport function caller() {\n  return foo()\n}\nexport function outer() {\n  return caller()\n}\n"
  })
  try {
    const defaultSymbol = await runRead(root, { path: 'src/a.js', symbol: 'foo' })
    assert.match(defaultSymbol, /调用方:\n      src\/use\.js caller\[2,4\]\n        3 \| {3}return foo\(\)/)
    assert.doesNotMatch(defaultSymbol, /src\/a\.js foo\[3,6\] ->/)
    assert.doesNotMatch(defaultSymbol, /outer\[5,7\]/)
    assert.ok(defaultSymbol.indexOf('调用方:') > defaultSymbol.indexOf('6 | }'))

    const multiSymbol = await runRead(root, { path: 'src/a.js', symbol: 'foo, Bar › method' })
    assert.match(multiSymbol, /调用方:\n      src\/use\.js caller\[2,4\]/)
    assert.ok(multiSymbol.indexOf('调用方:') < multiSymbol.indexOf('文件：src/a.js range[9,11]'))
    assert.match(multiSymbol, /调用方:未找到调用方/)

    const noChain = await runRead(root, { path: 'src/a.js', symbol: 'foo', chain: false })
    assert.doesNotMatch(noChain, /调用方/)

    const whole = await runRead(root, { path: 'src/a.js', whole: true, chain: true })
    assert.doesNotMatch(whole, /调用方/)

    const focus = await runRead(root, { path: 'src/a.js', symbol: 'foo', outline: true, chain: true })
    assert.doesNotMatch(focus, /调用方/)
  } finally {
    removeWorkspace(root)
  }
})

test('read shows soft symbol guidance when $file$ range is used on a file with symbols', async () => {
  const root = makeWorkspace({ 'src/sample.js': SAMPLE_JS, 'src/plain.txt': 'line one\nline two\n' })
  const prev = process.env.DEEP9999_SKILL_READ_HINT
  try {
    delete process.env.DEEP9999_SKILL_READ_HINT
    const direct = await runRead(root, { path: 'src/sample.js', symbol: '$file$[1,2]' })
    assert.match(direct, /1 \| import \{ x \}/)
    assert.match(direct, /提示：发现 \$file\$\[1,2\] 参数；建议改用具体 "symbol\[起,止\]" 参数\./)
    assert.equal(direct.match(/提示：发现/g)?.length, 1)

    const focused = await runRead(root, { path: 'src/sample.js', outline: true, symbol: '$file$[1,2],foo' })
    assert.match(focused, /提示：发现 \$file\$\[1,2\] 参数/)
    assert.equal(focused.match(/提示：发现/g)?.length, 1)

    const bySymbol = await runRead(root, { path: 'src/sample.js', symbol: 'foo[1,6]' })
    assert.doesNotMatch(bySymbol, /提示：发现/)
    const plainOutline = await runRead(root, { path: 'src/sample.js', outline: true })
    assert.doesNotMatch(plainOutline, /提示：发现/)

    const noSymbols = await runRead(root, { path: 'src/plain.txt', symbol: '$file$[1,2]' })
    assert.doesNotMatch(noSymbols, /提示：发现/)

    process.env.DEEP9999_SKILL_READ_HINT = '0'
    const disabled = await runRead(root, { path: 'src/sample.js', symbol: '$file$[1,2]' })
    assert.doesNotMatch(disabled, /提示：发现/)
  } finally {
    if (prev === undefined) delete process.env.DEEP9999_SKILL_READ_HINT
    else process.env.DEEP9999_SKILL_READ_HINT = prev
    removeWorkspace(root)
  }
})

test('read caller chain shows at most 10 callers and hints when truncated', async () => {
  const callers = (count) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [
        `src/caller${String(i + 1).padStart(2, '0')}.js`,
        `export function caller${i + 1}() {\n  return foo()\n}\n`
      ])
    )
  const root = makeWorkspace({
    'src/a.js': 'export function foo() {\n  return 1\n}\n',
    ...callers(12)
  })
  try {
    const out = await runRead(root, { path: 'src/a.js', symbol: 'foo' })
    const chain = out.slice(out.indexOf('调用方:'))
    assert.equal((chain.match(/^      src\//gm) ?? []).length, 10)
    assert.match(chain, /提示：调用方超过 10 个，已截断，仅显示前 10 个/)

    const exactRoot = makeWorkspace({
      'src/a.js': 'export function foo() {\n  return 1\n}\n',
      ...callers(10)
    })
    try {
      const exact = await runRead(exactRoot, { path: 'src/a.js', symbol: 'foo' })
      assert.equal((exact.match(/^      src\//gm) ?? []).length, 10)
      assert.doesNotMatch(exact, /调用方超过 10 个/)
    } finally {
      removeWorkspace(exactRoot)
    }
  } finally {
    removeWorkspace(root)
  }
})

