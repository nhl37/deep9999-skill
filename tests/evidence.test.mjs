import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { collectEvidence, runEvidence } from '../scripts/lib/evidence.mjs'
import { makeWorkspace, removeWorkspace, runCli } from './helpers.mjs'

test('evidence reports unavailable runtime, artifacts with contains and file hash', async () => {
  const root = makeWorkspace({
    'src/a.js': 'export const a = 1\n',
    'dist/app.js': 'console.log("needle")\n',
    'dist/build-meta.json': JSON.stringify({
      version: '1.2.3',
      builtAt: '2026-12-19T00:00:00.000Z',
      strings: ['中文文案']
    })
  })
  try {
    const missingRuntime = join(root, 'no-runtime.json')
    const output = await runEvidence(root, {
      scope: 'runtime,artifacts,files',
      paths: 'src/a.js',
      contains: 'needle,中文文案,missing',
      runtimeFile: missingRuntime
    })
    assert.match(output, /^【证据】verdict=insufficient_runtime_evidence runtime=unavailable artifacts=available duplicates=skipped/)
    assert.match(output, /\[EV-runtime\] unavailable：指定的 runtime-evidence\.json 不存在/)
    assert.match(output, /\[EV-artifact\] dist\/app\.js .* size=\d+ version=1\.2\.3/)
    assert.match(output, /\[EV-contains\] dist\/app\.js needle 命中 x1（产物正文）/)
    assert.match(output, /\[EV-contains\] dist\/app\.js 中文文案 命中 x1（build-meta\.strings）/)
    assert.match(output, /\[EV-contains\] dist\/app\.js missing 未命中/)
    assert.match(output, /\[EV-file\] src\/a\.js hash=[0-9a-f]{8} mtime=.+ size=19/)
    assert.match(output, /\[EV-missing\] runtime：/)
  } finally {
    removeWorkspace(root)
  }
})

test('evidence reads runtime file and computes matched verdict', async () => {
  const root = makeWorkspace({
    'src/a.js': 'export const a = 1\n',
    'runtime.json': JSON.stringify({
      isPackaged: false,
      pid: 123,
      startedAt: '2026-12-19T00:00:00.000Z',
      version: '1.0.0',
      appPath: '/app',
      execPath: '/app/bin'
    })
  })
  try {
    const output = await runEvidence(root, {
      scope: 'runtime',
      runtimeFile: join(root, 'runtime.json')
    })
    assert.match(output, /^【证据】verdict=matched runtime=available artifacts=skipped duplicates=skipped/)
    assert.match(output, /\[EV-runtime\] packaged=false pid=123 started=\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} version=1\.0\.0/)
    assert.match(output, /\[EV-runtime\] appPath=\/app execPath=\/app\/bin/)
    assert.doesNotMatch(output, /\[EV-missing\]/)
  } finally {
    removeWorkspace(root)
  }
})

test('evidence duplicate index finds repeated definitions and symbol locations', async () => {
  const root = makeWorkspace({
    'src/a.js': 'export function dup() {\n  return 1\n}\n',
    'src/b.js': 'export function dup() {\n  return 2\n}\n',
    'src/c.js': 'export function uniqueFn() {\n  return 3\n}\n'
  })
  try {
    const groups = await runEvidence(root, { scope: 'duplicates' })
    assert.match(groups, /\[EV-dup\] 重复定义组=1 索引文件=3 语法缺失=0（内置 tree-sitter 索引）/)
    assert.match(groups, /\[EV-dup\] dup x2/)
    assert.match(groups, /src\/a\.js:1 function 源码/)

    const symbol = await runEvidence(root, { symbol: 'dup' })
    assert.match(symbol, /duplicates=available/)
    assert.match(symbol, /\[EV-dup\] dup x2/)
    assert.match(symbol, /src\/b\.js:1 function 源码/)

    const none = await runEvidence(root, { symbol: 'noSuchSymbol' })
    assert.match(none, /\[EV-dup\] unavailable：索引里没有符号 noSuchSymbol/)
  } finally {
    removeWorkspace(root)
  }
})

test('evidence file paths are not restricted to workspace and CLI command works', async () => {
  const root = makeWorkspace({ 'src/a.js': 'export const a = 1\n' })
  const outside = makeWorkspace({ 'outside.txt': 'outside\n' })
  try {
    const missing = await collectEvidence(root, {
      scope: 'files',
      paths: ['../definitely-missing-9999.txt']
    })
    assert.match(missing, /\[EV-file\] \.\.\/definitely-missing-9999\.txt error=文件不存在/)
    const external = await collectEvidence(root, {
      scope: 'files',
      paths: [join(outside, 'outside.txt')]
    })
    assert.match(external, /\[EV-file\] .*outside\.txt hash=/)
    const cli = runCli(root, [
      'evidence',
      '--scope',
      'files',
      '--paths',
      'src/a.js',
      '--no-run-log'
    ])
    assert.equal(cli.status, 0, cli.stderr)
    assert.match(cli.stdout, /\[EV-file\] src\/a\.js hash=/)
    const badScope = runCli(root, ['evidence', '--scope', 'bogus', '--no-run-log'])
    assert.equal(badScope.status, 1)
    assert.match(badScope.stderr, /scope 只能是/)
  } finally {
    removeWorkspace(root)
    removeWorkspace(outside)
  }
})
