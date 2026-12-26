import './helpers.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadLedger } from '../scripts/lib/ledger.mjs'
import {
  applyFilePatchDetailed,
  formatPatchResult,
  normalizePatchEdits,
  runPatch
} from '../scripts/lib/patch.mjs'
import { parseRangeMark } from '../scripts/lib/range.mjs'
import { runRead } from '../scripts/lib/read.mjs'
import { makeWorkspace, removeWorkspace } from './helpers.mjs'

const FIVE_LINES = [
  'const keep = 0',
  'const target = 1',
  'const other = 2',
  'const target = 3',
  'const end = 4',
  ''
].join('\n')

function editsOf(list, options) {
  return normalizePatchEdits(list, options)
}

test('normalizePatchEdits validates anchor protocol and ignores edit-level symbol/range', () => {
  const normalized = editsOf([
    {
      old_start: 'a',
      old_end: 'b',
      new_text: 'c',
      symbol: 'x',
      range: 'range[1,2]'
    }
  ])
  assert.deepEqual(normalized, [{ oldStart: 'a', oldEnd: 'b', newText: 'c' }])
  assert.throws(() => normalizePatchEdits([]), /非空数组/)
  assert.throws(() => normalizePatchEdits('x'), /非空数组/)
  assert.throws(
    () =>
      normalizePatchEdits(
        Array.from({ length: 33 }, () => ({ old_start: 'a', old_end: 'b', new_text: 'c' }))
      ),
    /最多修改 32 处/
  )
  assert.throws(
    () => normalizePatchEdits([{ old_text: 'a', new_text: 'b' }]),
    /不再使用 old_text/
  )
  assert.throws(
    () => normalizePatchEdits([{ old_start: 'a', old_end: 'b', new_text: 'c', regex: true }]),
    /不再使用 old_text/
  )
  assert.throws(
    () => normalizePatchEdits([{ start_line: 1, old_start: 'a', old_end: 'b', new_text: 'c' }]),
    /start_line/
  )
  assert.throws(() => normalizePatchEdits([{ new_text: 'b' }]), /old_start/)
  assert.throws(() => normalizePatchEdits([{ old_start: 1, old_end: 'b', new_text: 'c' }]), /old_start/)
  assert.throws(
    () => normalizePatchEdits([{ old_start: '', old_end: 'b', new_text: 'c' }]),
    /old_start 不能为空/
  )
  assert.deepEqual(
    normalizePatchEdits([{ old_start: 'a', new_text: 'c' }]),
    [{ oldStart: 'a', oldEnd: '', newText: 'c' }]
  )
  assert.throws(
    () => normalizePatchEdits([{ old_start: 'a', old_end: 1, new_text: 'c' }]),
    /old_end 必须是字符串/
  )
  assert.deepEqual(
    normalizePatchEdits([{ old_start: 'a', old_end: '', new_text: 'c' }]),
    [{ oldStart: 'a', oldEnd: '', newText: 'c' }]
  )
  assert.throws(
    () => normalizePatchEdits([{ old_start: 'a', old_end: 'a', new_text: 'c' }]),
    /不能相同/
  )
  assert.throws(
    () => normalizePatchEdits([{ old_start: 'a', old_end: 'b', middle_regex: 1, new_text: 'c' }]),
    /middle_regex/
  )
  assert.throws(
    () => normalizePatchEdits([{ old_start: 'a', old_end: 'b', middle_regex: '', new_text: 'c' }]),
    /middle_regex 不能为空/
  )
  assert.throws(
    () => normalizePatchEdits([{ old_start: 'a', old_end: 'b', middle_regex: '(', new_text: 'c' }]),
    /合法的正则表达式/
  )
  assert.throws(
    () => normalizePatchEdits([{ old_start: 'a', old_end: 'b' }]),
    /new_text/
  )
  assert.throws(
    () => normalizePatchEdits([{ old_start: '$delete symbol$', old_end: 'b', new_text: 'c' }]),
    /必须给顶层 --symbol/
  )
  assert.throws(
    () => normalizePatchEdits([{ old_start: '$delete symbol$' }], { symbol: '$file$' }),
    /删除整份文件/
  )
  assert.throws(
    () =>
      normalizePatchEdits([{ old_start: '$delete symbol$', new_text: 'x' }], { symbol: 'A › b' }),
    /不用给 new_text/
  )
  assert.deepEqual(
    normalizePatchEdits([{ old_start: '$delete symbol$' }], { symbol: 'A › b' }),
    [{ oldStart: '$delete symbol$', newText: '', symbol: 'A › b', deleteSymbol: 'A › b' }]
  )
  assert.throws(
    () => normalizePatchEdits([{ old_start: '$delete lines$', old_end: '}', new_text: '' }]),
    /已停用/
  )
})

test('literal anchor match applies only when unique inside range', () => {
  const edits = editsOf([{ old_start: 'const target =', old_end: '1', new_text: 'const target = 100' }])
  const result = applyFilePatchDetailed(FIVE_LINES, edits, {
    path: 'a.js',
    rangeText: 'range[1,3]',
    parsedRange: { start: 1, end: 3 }
  })
  assert.equal(result.failures.length, 0)
  assert.equal(result.spots.length, 1)
  assert.equal(result.spots[0].line, 2)
  assert.match(result.updated, /const target = 100/)
  assert.match(result.updated, /const target = 3/)
  assert.equal(formatPatchResult(result), '已写入')
})

test('empty old_end replaces only old_start when unique', () => {
  const edits = editsOf([{ old_start: 'const other = 2', old_end: '', new_text: 'const other = 20' }])
  const result = applyFilePatchDetailed(FIVE_LINES, edits, {
    path: 'a.js',
    rangeText: 'range[1,5]',
    parsedRange: { start: 1, end: 5 }
  })
  assert.equal(result.failures.length, 0)
  assert.equal(result.spots.length, 1)
  assert.equal(result.updated, 'const keep = 0\nconst target = 1\nconst other = 20\nconst target = 3\nconst end = 4\n')
})

test('empty old_end rejects non-unique old_start', () => {
  const edits = editsOf([{ old_start: 'const target', old_end: '', new_text: 'const changed' }])
  const result = applyFilePatchDetailed(FIVE_LINES, edits, {
    path: 'a.js',
    rangeText: 'range[1,5]',
    parsedRange: { start: 1, end: 5 }
  })
  assert.equal(result.spots.length, 0)
  assert.equal(result.failures.length, 1)
  assert.match(result.failures[0].message, /匹配到 2 段数据/)
  assert.equal(result.updated, FIVE_LINES)
})

test('multiple matches inside scope are rejected without fallback', () => {
  const edits = editsOf([{ old_start: 'const target', old_end: '=', new_text: 'const changed' }])
  const result = applyFilePatchDetailed(FIVE_LINES, edits, {
    path: 'a.js',
    rangeText: 'range[1,5]',
    parsedRange: { start: 1, end: 5 }
  })
  assert.equal(result.spots.length, 0)
  assert.equal(result.failures.length, 1)
  assert.match(result.failures[0].message, /匹配到 2 段数据/)
  assert.equal(result.updated, FIVE_LINES)
  assert.match(formatPatchResult(result), /另有 1 处未写入/)
})

test('out-of-scope miss falls back to unique whole-file match and reports it', () => {
  const edits = editsOf([{ old_start: 'const end =', old_end: '4', new_text: 'const end = 40' }])
  const result = applyFilePatchDetailed(FIVE_LINES, edits, {
    path: 'a.js',
    rangeText: 'range[1,2]',
    parsedRange: { start: 1, end: 2 }
  })
  assert.equal(result.failures.length, 0)
  assert.equal(result.spots.length, 1)
  assert.equal(result.spots[0].fallbackReason, 'range「range[1,2]」内找不到 old_start→old_end')
  assert.equal(result.spots[0].line, 5)
  assert.match(result.updated, /const end = 40/)
  const output = formatPatchResult(result)
  assert.match(output, /已写入/)
  assert.match(output, /其中 1 处未在指定范围找到 old_start→old_end，已改为整文件唯一匹配完成/)
  assert.match(
    output,
    /range「range\[1,2\]」内找不到 old_start→old_end，已改为整文件唯一匹配继续执行。/
  )
})

test('out-of-scope miss with multiple whole-file matches fails', () => {
  const edits = editsOf([{ old_start: 'const target', old_end: '=', new_text: 'const changed' }])
  const result = applyFilePatchDetailed(FIVE_LINES, edits, {
    path: 'a.js',
    rangeText: 'range[1,1]',
    parsedRange: { start: 1, end: 1 }
  })
  assert.equal(result.spots.length, 0)
  assert.equal(result.failures.length, 1)
  assert.match(result.failures[0].message, /已改为整文件唯一匹配，但匹配到 2 处/)
  assert.equal(result.updated, FIVE_LINES)
})

test('whole-file scope requires exactly one match', () => {
  const ok = applyFilePatchDetailed(
    FIVE_LINES,
    editsOf([{ old_start: 'const other =', old_end: '2', new_text: 'const other = 20' }]),
    { path: 'a.js' }
  )
  assert.equal(ok.spots.length, 1)
  assert.equal(ok.failures.length, 0)
  const missing = applyFilePatchDetailed(
    FIVE_LINES,
    editsOf([{ old_start: 'nope', old_end: 'x', new_text: 'x' }]),
    { path: 'a.js' }
  )
  assert.equal(missing.spots.length, 0)
  assert.match(missing.failures[0].message, /找不到 old_start/)
  const many = applyFilePatchDetailed(
    FIVE_LINES,
    editsOf([{ old_start: 'const target', old_end: '=', new_text: 'x' }]),
    { path: 'a.js' }
  )
  assert.match(many.failures[0].message, /匹配到 2 段数据/)
})

test('old_end can overlap old_start tail or fall fully inside old_start', () => {
  const overlap = applyFilePatchDetailed(
    'const value = foo.bar()\n',
    editsOf([{ old_start: 'foo.bar', old_end: 'bar()', new_text: 'baz()' }]),
    { path: 'a.js' }
  )
  assert.equal(overlap.failures.length, 0)
  assert.equal(overlap.updated, 'const value = baz()\n')

  const inside = applyFilePatchDetailed(
    'const value = foo.bar()\n',
    editsOf([{ old_start: 'foo.bar()', old_end: 'bar', new_text: 'baz()' }]),
    { path: 'a.js' }
  )
  assert.equal(inside.failures.length, 0)
  assert.equal(inside.updated, 'const value = baz()\n')

  const suffix = applyFilePatchDetailed(
    'const annualized = occupiedDays >= 20 && equity > 0 ? Math.pow(equity, 252 / occupiedDays) - 1 : 0;\n',
    editsOf([{
      old_start: 'const annualized = occupiedDays >= 20 && equity > 0 ? Math.pow(equity, 252 / occupiedDays) - 1 : 0;',
      old_end: 'Math.pow(equity, 252 / occupiedDays) - 1 : 0;',
      new_text: 'const annualized = occupiedDays >= 20 && nav > 0 ? Math.pow(nav, 252 / occupiedDays) - 1 : 0;'
    }]),
    { path: 'a.js' }
  )
  assert.equal(suffix.failures.length, 0)
  assert.equal(suffix.updated, 'const annualized = occupiedDays >= 20 && nav > 0 ? Math.pow(nav, 252 / occupiedDays) - 1 : 0;\n')
})

test('middle_regex constrains text between anchors and reports summary', () => {
  const content = '// fake\nconst value = compute(123, 456)\n// tail\n'
  const result = applyFilePatchDetailed(
    content,
    editsOf([
      {
        old_start: 'compute(',
        old_end: ')',
        middle_regex: '\\d+, \\d+',
        new_text: 'compute(0, 0)'
      }
    ]),
    { path: 'a.js' }
  )
  assert.equal(result.failures.length, 0)
  assert.equal(result.spots.length, 1)
  assert.match(result.spots[0].middleRegexMatch, /compute\(123, 456\)/)
  const output = formatPatchResult(result)
  assert.match(output, /1 处按 middle_regex 匹配/)
  assert.match(output, /- 第 1 处 middle_regex 匹配：compute\(123, 456\)/)
  assert.equal(result.updated, '// fake\nconst value = compute(0, 0)\n// tail\n')

  const miss = applyFilePatchDetailed(
    content,
    editsOf([
      {
        old_start: 'compute(',
        old_end: ')',
        middle_regex: '^abc$',
        new_text: 'compute(0, 0)'
      }
    ]),
    { path: 'a.js' }
  )
  assert.equal(miss.spots.length, 0)
  assert.match(miss.failures[0].message, /不匹配 middle_regex/)
})

test('delete whole symbol via $delete symbol$ removes its lines', () => {
  const content = [
    'class Alpha {',
    '  run() {',
    "    return 'same'",
    '  }',
    '}',
    'class Beta {',
    '  run() {',
    "    return 'same'",
    '  }',
    '}',
    ''
  ].join('\n')
  const edits = editsOf([{ old_start: '$delete symbol$' }], { symbol: 'Alpha › run' })
  const result = applyFilePatchDetailed(content, edits, {
    path: 'a.js',
    symbol: 'Alpha › run'
  })
  assert.equal(result.failures.length, 0)
  assert.equal(result.spots.length, 1)
  assert.equal(result.spots[0].oldLines, 3)
  assert.equal(result.spots[0].newLines, 0)
  assert.equal(
    result.updated,
    ['class Alpha {', '}', 'class Beta {', '  run() {', "    return 'same'", '  }', '}', ''].join(
      '\n'
    )
  )
  assert.equal(formatPatchResult(result), '已写入')
})

test('symbol scope resolves via outline and falls back when symbol missing', () => {
  const content = [
    'class Alpha {',
    '  run() {',
    "    return 'same'",
    '  }',
    '}',
    'class Beta {',
    '  run() {',
    "    return 'same'",
    '  }',
    '}',
    ''
  ].join('\n')
  const scoped = applyFilePatchDetailed(
    content,
    editsOf([{ old_start: "return '", old_end: "same'", new_text: "return 'alpha'" }]),
    { path: 'a.js', symbol: 'Alpha › run' }
  )
  assert.equal(scoped.failures.length, 0)
  assert.equal(scoped.spots.length, 1)
  assert.match(scoped.updated, /return 'alpha'/)
  assert.match(scoped.updated, /class Beta \{\n {2}run\(\) \{\n {4}return 'same'/)
  assert.equal(scoped.spots[0].fallbackReason, undefined)

  const missingSymbol = applyFilePatchDetailed(
    'const unique = 1\n',
    editsOf([{ old_start: 'const unique =', old_end: '1', new_text: 'const unique = 2' }]),
    { path: 'a.js', symbol: 'Missing › thing' }
  )
  assert.equal(missingSymbol.failures.length, 0)
  assert.match(missingSymbol.spots[0].fallbackReason, /symbol「Missing › thing」无法定位/)
  assert.equal(missingSymbol.updated, 'const unique = 2\n')
})

test('sequential edits track line delta and partial failures do not block others', () => {
  const content = 'const a = 1\nconst b = 2\nconst c = 3\n'
  const result = applyFilePatchDetailed(
    content,
    editsOf([
      {
        old_start: 'const a',
        old_end: '= 1',
        new_text: 'const a = 10\nconst a2 = 11'
      },
      { old_start: 'not-there', old_end: 'x', new_text: 'x' },
      { old_start: 'const c', old_end: '= 3', new_text: 'const c = 30' }
    ]),
    { path: 'a.js', rangeText: 'range[1,3]', parsedRange: { start: 1, end: 3 } }
  )
  assert.equal(result.spots.length, 2)
  assert.equal(result.failures.length, 1)
  assert.equal(result.failures[0].index, 1)
  assert.equal(result.updated, 'const a = 10\nconst a2 = 11\nconst b = 2\nconst c = 30\n')
  const output = formatPatchResult(result)
  assert.match(output, /^已写入 2 处$/m)
  assert.match(output, /另有 1 处未写入/)
  assert.match(output, /第 2 处/)
})

test('no-op edit reports nothing to write', () => {
  const result = applyFilePatchDetailed(
    'const a = 1\n',
    editsOf([{ old_start: 'const a', old_end: '= 1', new_text: 'const a = 1' }]),
    { path: 'a.js' }
  )
  assert.equal(result.spots.length, 0)
  assert.equal(result.failures.length, 0)
  assert.equal(formatPatchResult(result), '没有需要写入的修改')
})

test('parseRangeMark tolerates verbatim-copy variants and rejects numbers-only', () => {
  assert.deepEqual(parseRangeMark('range[12,100]'), { start: 12, end: 100 })
  assert.deepEqual(parseRangeMark('[12,100]'), { start: 12, end: 100 })
  assert.deepEqual(parseRangeMark('RANGE [ 12 , 100 ]'), { start: 12, end: 100 })
  assert.equal(parseRangeMark('12,100'), null)
  assert.equal(parseRangeMark('range[100,12]'), null)
  assert.equal(parseRangeMark('range[0,10]'), null)
})

test('runPatch validates mutual exclusion, range message and delete range', async () => {
  const root = makeWorkspace({ 'src/a.js': 'const a = 1\n' })
  try {
    await assert.rejects(
      () =>
        runPatch(root, {
          path: 'src/a.js',
          symbol: 'foo',
          range: 'range[1,1]',
          edits: JSON.stringify([
            { old_start: 'const a =', old_end: '1', new_text: 'const a = 2' }
          ])
        }),
      /互斥/
    )
    await assert.rejects(
      () =>
        runPatch(root, {
          path: 'src/a.js',
          range: '1,1',
          edits: JSON.stringify([
            { old_start: 'const a =', old_end: '1', new_text: 'const a = 2' }
          ])
        }),
      /复制 read 首行/
    )
    await assert.rejects(
      () =>
        runPatch(root, {
          path: 'src/a.js',
          range: 'range[1,1]',
          edits: JSON.stringify([{ old_start: '$delete symbol$' }])
        }),
      /按符号删除/
    )
  } finally {
    removeWorkspace(root)
  }
})

test('runPatch writes with range variants, accepts bare array edits, preserves BOM and CRLF', async () => {
  const raw = '\uFEFFconst a = 1;\r\nconst b = 2;\r\n'
  const root = makeWorkspace({ 'src/a.js': raw })
  try {
    const result = await runPatch(root, {
      path: 'src/a.js',
      range: '[1,2]',
      edits: JSON.stringify([
        { old_start: 'const a =', old_end: '1;', new_text: 'const a = 10;\nconst c = 3;' }
      ])
    })
    assert.equal(result.exitCode, 0)
    assert.match(result.output, /已写入/)
    const written = readFileSync(join(root, 'src', 'a.js'), 'utf8')
    assert.equal(written, '\uFEFFconst a = 10;\r\nconst c = 3;\r\nconst b = 2;\r\n')
  } finally {
    removeWorkspace(root)
  }
})

test('runPatch dryRun previews without writing; stale ledger requires force; write invalidates ledger', async () => {
  const root = makeWorkspace({ 'src/a.js': 'const x = 1\n' })
  const prev = process.env.DEEP9999_SKILL_READ_LEDGER
  process.env.DEEP9999_SKILL_READ_LEDGER = '1'
  try {
    const readOpts = { path: 'src/a.js', whole: true }
    const preview = await runPatch(root, {
      ...readOpts,
      dryRun: true,
      edits: JSON.stringify([{ old_start: 'const x =', old_end: '1', new_text: 'const x = 2' }])
    })
    assert.equal(preview.exitCode, 0)
    assert.match(preview.output, /预览（未写入）/)
    assert.equal(readFileSync(join(root, 'src', 'a.js'), 'utf8'), 'const x = 1\n')

    await runPatch(root, {
      ...readOpts,
      edits: JSON.stringify([{ old_start: 'const x =', old_end: '1', new_text: 'const x = 2' }])
    })
    assert.equal(loadLedger(root).files['src/a.js'], undefined)

    await runRead(root, readOpts)
    writeFileSync(join(root, 'src', 'a.js'), 'const x = 20\n')
    await assert.rejects(
      () =>
        runPatch(root, {
          path: 'src/a.js',
          edits: JSON.stringify([
            { old_start: 'const x =', old_end: '20', new_text: 'const x = 30' }
          ])
        }),
      /文件在读取后已发生变化/
    )
    const forced = await runPatch(root, {
      path: 'src/a.js',
      force: true,
      edits: JSON.stringify([{ old_start: 'const x =', old_end: '20', new_text: 'const x = 30' }])
    })
    assert.equal(forced.exitCode, 0)
    assert.equal(readFileSync(join(root, 'src', 'a.js'), 'utf8'), 'const x = 30\n')
  } finally {
    if (prev === undefined) {
      delete process.env.DEEP9999_SKILL_READ_LEDGER
    } else {
      process.env.DEEP9999_SKILL_READ_LEDGER = prev
    }
    removeWorkspace(root)
  }
})

test('runPatch tolerates common invalid quote escapes like \\x27', async () => {
  const root = makeWorkspace({ 'src/a.js': 'const a = 1\n' })
  try {
    const result = await runPatch(root, {
      path: 'src/a.js',
      edits: '[{"old_start":"const a =","old_end":"1","new_text":"const a = \\x27x\\x27"}]'
    })
    assert.equal(result.exitCode, 0)
    assert.match(result.output, /已写入/)
    assert.equal(readFileSync(join(root, 'src', 'a.js'), 'utf8'), "const a = 'x'\n")

    await assert.rejects(
      () =>
        runPatch(root, {
          path: 'src/a.js',
          edits: 'not-json'
        }),
      /edits JSON 解析失败/
    )
  } finally {
    removeWorkspace(root)
  }
})

test('runPatch partial failures return exit code 1 while successful edits persist', async () => {
  const root = makeWorkspace({ 'src/a.js': 'const a = 1\nconst b = 2\n' })
  try {
    const result = await runPatch(root, {
      path: 'src/a.js',
      edits: JSON.stringify({
        edits: [
          { old_start: 'const a =', old_end: '1', new_text: 'const a = 10' },
          { old_start: 'missing', old_end: 'x', new_text: 'x' },
          { old_start: 'const b =', old_end: '2', new_text: 'const b = 20' }
        ]
      })
    })
    assert.equal(result.exitCode, 1)
    assert.equal(result.spots, 2)
    assert.equal(result.failures, 1)
    assert.match(result.output, /已写入 2 处/)
    assert.match(result.output, /另有 1 处未写入/)
    assert.equal(readFileSync(join(root, 'src', 'a.js'), 'utf8'), 'const a = 10\nconst b = 20\n')
  } finally {
    removeWorkspace(root)
  }
})

test('path existence is the only check; sensitive dirs and external paths are allowed', async () => {
  const root = makeWorkspace({ '.git/config': '[core]\n', 'node_modules/x/index.js': 'x' })
  const outside = makeWorkspace({ 'note.txt': 'outside\n' })
  try {
    await runRead(root, { path: '.git/config', whole: true })
    await runRead(root, { path: 'node_modules/x/index.js', whole: true })
    await runRead(root, { path: join(outside, 'note.txt'), whole: true })
    await assert.rejects(
      () => runRead(root, { path: '/path/that/does/not/exist-9999.txt', whole: true }),
      /文件不存在/
    )
  } finally {
    removeWorkspace(root)
    removeWorkspace(outside)
  }
})
