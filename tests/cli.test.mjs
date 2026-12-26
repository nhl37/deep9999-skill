import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLI_PATH, makeFakeTypeScript, makeWorkspace, removeWorkspace, runCli, writeTestLicense } from './helpers.mjs'
import { buildTurn, parseSession } from '../scripts/lib/qa-inspect.mjs'
import { getSkillVariant, getSkillVersion } from '../scripts/lib/skill-version.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const INSTALL_PATH = join(HERE, '..', 'scripts', 'install.mjs')

test('CLI version, help and unknown command', () => {
  const root = makeWorkspace({})
  try {
    const version = runCli(root, ['version'])
    assert.equal(version.status, 0)
    assert.match(version.stdout.trim(), /^\d+\.\d+\.\d+$/)
    const help = runCli(root, ['help'])
    assert.equal(help.status, 0)
    assert.match(help.stdout, /D9Coder：受控扫描、读取与补丁写入/)
    assert.match(help.stdout, /patch/)
    assert.match(help.stdout, /read_long_line/)
    const empty = runCli(root, [])
    assert.equal(empty.status, 0)
    assert.match(empty.stdout, /用法：/)
    const unknown = runCli(root, ['nope'])
    assert.equal(unknown.status, 1)
    assert.match(unknown.stderr, /错误：未知命令：nope/)
  } finally {
    removeWorkspace(root)
  }
})

test('CLI scan writes debug logs to stderr only and keeps report in stdout', () => {
  const root = makeWorkspace({ 'src/a.js': 'const alpha = 1\n' })
  try {
    const result = runCli(root, ['scan', '--keywords', 'alpha', '--debug'])
    assert.equal(result.status, 0)
    assert.match(result.stdout, /^【辅助扫描·只读事实，非结论；路径与行号以源码为准】/)
    assert.match(result.stdout, /src\/a\.js[\s\S]*alpha: r1 \| const alpha = 1/)
    assert.doesNotMatch(result.stdout, /\[debug /)
    assert.match(result.stderr, /\[debug \d{4}-\d{2}-\d{2}T/)
    assert.match(result.stderr, /scan: report rendered in memory/)
    assert.equal(existsSync(join(root, '.deep9999-skill', 'filters.json')), true)
    const devDefault = runCli(root, ['scan', '--keywords', 'alpha'])
    assert.equal(devDefault.status, 0)
    assert.doesNotMatch(devDefault.stderr, /\[debug /)
    assert.equal(existsSync(join(root, '.deep9999-skill', 'runs.jsonl')), true)
    const quiet = runCli(root, ['scan', '--keywords', 'alpha'], { env: { DEEP9999_SKILL_DEBUG: '0' } })
    assert.equal(quiet.status, 0)
    assert.doesNotMatch(quiet.stderr, /\[debug /)
    const forced = runCli(root, ['scan', '--keywords', 'alpha'], { env: { DEEP9999_SKILL_DEBUG: '1' } })
    assert.equal(forced.status, 0)
    assert.match(forced.stderr, /\[debug /)
  } finally {
    removeWorkspace(root)
  }
})

test('CLI scan --no-filters-write does not create state files', () => {
  const root = makeWorkspace({ 'src/a.js': 'const alpha = 1\n' })
  try {
    const result = runCli(root, ['scan', '--keywords', 'alpha', '--no-filters-write'])
    assert.equal(result.status, 0)
    assert.match(result.stdout, /alpha: r1 \| const alpha = 1/)
    assert.equal(existsSync(join(root, '.deep9999-skill', 'filters.json')), false)
    assert.equal(existsSync(join(root, '.deep9999-skill', 'read-ledger.json')), false)
  } finally {
    removeWorkspace(root)
  }
})

test('CLI read on TS uses built-in Tree-sitter without a compiler', () => {
  const root = makeWorkspace({ 'src/x.ts': 'export function hi() {\n  return 1\n}\n' })
  try {
    const result = runCli(root, ['read', '--path', 'src/x.ts', '--outline'])
    assert.equal(result.status, 0)
    assert.match(result.stdout, /骨架来源：tree-sitter/)
    assert.match(result.stdout, /L2 函数 hi \[1,3\]/)
  } finally {
    removeWorkspace(root)
  }
})

test('CLI read uses built-in parser even when TypeScript compiler exists', () => {
  const root = makeWorkspace({ 'src/x.ts': 'export function hi() {\n  return 1\n}\n' })
  try {
    makeFakeTypeScript(root)
    const result = runCli(root, ['read', '--path', 'src/x.ts', '--outline'])
    assert.equal(result.status, 0)
    assert.match(result.stdout, /骨架来源：tree-sitter/)
    assert.match(result.stdout, /L2 函数 hi \[1,3\]/)
  } finally {
    removeWorkspace(root)
  }
})

test('CLI accepts --file as alias of --path', () => {
  const root = makeWorkspace({ 'src/x.ts': 'export function hi() {\n  return 1\n}\n' })
  try {
    const viaFlag = runCli(root, ['read', '--file', 'src/x.ts', '--outline'])
    assert.equal(viaFlag.status, 0, viaFlag.stderr)
    assert.match(viaFlag.stdout, /L2 函数 hi \[1,3\]/)
    const viaEquals = runCli(root, ['read', '--file=src/x.ts', '--symbol', '$file$[1,3]', '--fresh'])
    assert.equal(viaEquals.status, 0, viaEquals.stderr)
    assert.match(viaEquals.stdout, /return 1/)
    const removedRanges = runCli(root, ['read', '--file=src/x.ts', '--ranges', '[1,3]', '--fresh'])
    assert.equal(removedRanges.status, 1)
    assert.match(removedRanges.stderr, /需要指定 --outline \/ --skeleton \/ --symbol \/ --whole 之一/)
  } finally {
    removeWorkspace(root)
  }
})

test('CLI read --outline supports multiple files via comma, repeated --file and --paths', () => {
  const root = makeWorkspace({
    'src/a.js': 'export function alpha() {\n  return 1\n}\n',
    'src/b.js': 'export class Beta {\n  run() {\n    return 2\n  }\n}\n'
  })
  try {
    const comma = runCli(root, ['read', '--outline', '--path', 'src/a.js,src/b.js'])
    assert.equal(comma.status, 0, comma.stderr)
    assert.match(comma.stdout, /L1 src\/a\.js（共 3 行；骨架来源：tree-sitter）\nL2 函数 alpha \[1,3\]/)
    assert.match(comma.stdout, /L1 src\/b\.js（共 5 行；骨架来源：tree-sitter）\nL2 类 Beta \[1,5\]\nL3 方法 run \[2,4\]/)
    assert.ok(comma.stdout.indexOf('L1 src/a.js') < comma.stdout.indexOf('L1 src/b.js'))

    const repeated = runCli(root, ['read', '--outline', '--file', 'src/a.js', '--file', 'src/b.js'])
    assert.equal(repeated.status, 0, repeated.stderr)
    assert.equal(repeated.stdout, comma.stdout)

    const jsonPaths = runCli(root, ['read', '--outline', '--paths', '["src/a.js","src/b.js"]'])
    assert.equal(jsonPaths.status, 0, jsonPaths.stderr)
    assert.equal(jsonPaths.stdout, comma.stdout)

    const partial = runCli(root, ['read', '--outline', '--path', 'src/a.js,src/missing.js'])
    assert.equal(partial.status, 1)
    assert.match(partial.stdout, /L1 src\/a\.js（共 3 行；骨架来源：tree-sitter）/)
    assert.match(partial.stdout, /错误（src\/missing\.js）：文件不存在/)

    const withSymbol = runCli(root, ['read', '--outline', '--symbol', 'alpha', '--path', 'src/a.js,src/b.js'])
    assert.equal(withSymbol.status, 1)
    assert.match(withSymbol.stderr, /多文件仅支持 --outline \/ --skeleton/)
  } finally {
    removeWorkspace(root)
  }
})

test('CLI no longer exposes compiler command', () => {
  const root = makeWorkspace({})
  try {
    const status = runCli(root, ['compiler', 'status'])
    assert.equal(status.status, 1)
    assert.match(status.stderr, /未知命令：compiler/)
  } finally {
    removeWorkspace(root)
  }
})

test('CLI patch reads edits from stdin and returns exit codes for partial failures', () => {
  const root = makeWorkspace({ 'src/a.js': 'const a = 1\nconst b = 2\n' })
  try {
    const ok = runCli(root, ['patch', '--path', 'src/a.js', '--range', 'range[1,2]'], {
      input: JSON.stringify({
        edits: [{ old_start: 'const a =', old_end: '1', new_text: 'const a = 10' }]
      })
    })
    assert.equal(ok.status, 0)
    assert.match(ok.stdout, /已写入/)
    assert.match(readFileSync(join(root, 'src', 'a.js'), 'utf8'), /const a = 10/)

    const partial = runCli(root, ['patch', '--path', 'src/a.js', '--range', 'range[1,2]'], {
      input: JSON.stringify({
        edits: [
          { old_start: 'const b =', old_end: '2', new_text: 'const b = 20' },
          { old_start: 'missing', old_end: 'x', new_text: 'x' }
        ]
      })
    })
    assert.equal(partial.status, 1)
    assert.match(partial.stdout, /已写入 1 处/)
    assert.match(partial.stdout, /另有 1 处未写入/)
    assert.equal(readFileSync(join(root, 'src', 'a.js'), 'utf8'), 'const a = 10\nconst b = 20\n')
  } finally {
    removeWorkspace(root)
  }
})

test('CLI filters --json returns generated config', () => {
  const root = makeWorkspace({ 'src/a.js': 'a', 'node_modules/x.js': 'x' })
  try {
    const result = runCli(root, ['filters', '--json'])
    assert.equal(result.status, 0)
    const config = JSON.parse(result.stdout)
    assert.equal(config.version, 1)
    assert.ok(config.excludes.some((item) => item.path === 'node_modules'))
  } finally {
    removeWorkspace(root)
  }
})

test('CLI run log records invocation summary and failures in runs.jsonl', () => {
  const root = makeWorkspace({ 'src/a.js': 'const alpha = 1\n' })
  try {
    const noState = runCli(root, ['version'])
    assert.equal(noState.status, 0)
    assert.equal(existsSync(join(root, '.deep9999-skill', 'runs.jsonl')), false)

    const ok = runCli(root, ['scan', '--keywords', 'alpha'])
    assert.equal(ok.status, 0)
    const file = join(root, '.deep9999-skill', 'runs.jsonl')
    const first = JSON.parse(readFileSync(file, 'utf8').trim().split('\n')[0])
    assert.equal(first.command, 'scan')
    assert.equal(first.exitCode, 0)
    assert.equal(first.stdoutBytes, Buffer.byteLength(ok.stdout, 'utf8'))
    assert.ok(first.durationMs >= 0)
    assert.ok(first.time)
    assert.ok(first.argv.includes('--keywords'))

    const failed = runCli(root, ['read', '--path', 'missing.js'])
    assert.equal(failed.status, 1)
    const lines = readFileSync(file, 'utf8').trim().split('\n')
    const second = JSON.parse(lines[1])
    assert.equal(second.command, 'read')
    assert.equal(second.exitCode, 1)
    assert.match(second.error, /文件不存在/)
  } finally {
    removeWorkspace(root)
  }
})

test('CLI run log masks sensitive options, truncates long args, and can be disabled', () => {
  const root = makeWorkspace({ 'src/a.js': 'const alpha = 1\n' })
  try {
    const longNote = 'x'.repeat(600)
    const result = runCli(root, [
      'search',
      '--keywords',
      'alpha',
      '--note',
      longNote,
      '--api-key',
      'secret-value',
      '--token=abc123'
    ])
    assert.equal(result.status, 0)
    const file = join(root, '.deep9999-skill', 'runs.jsonl')
    const record = JSON.parse(readFileSync(file, 'utf8').trim())
    const joined = record.argv.join(' ')
    assert.doesNotMatch(joined, /secret-value/)
    assert.doesNotMatch(joined, /abc123/)
    assert.match(joined, /\*\*\*/)
    assert.ok(record.argv.some((item) => item.endsWith('chars)')))

    const before = readFileSync(file, 'utf8').trim().split('\n').length
    const disabledFlag = runCli(root, ['search', '--keywords', 'alpha', '--no-run-log'])
    assert.equal(disabledFlag.status, 0)
    const disabledEnv = runCli(root, ['search', '--keywords', 'alpha'], {
      env: { DEEP9999_SKILL_RUN_LOG: '0' }
    })
    assert.equal(disabledEnv.status, 0)
    assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, before)
  } finally {
    removeWorkspace(root)
  }
})

test('CLI read records successful exit code in runs.jsonl', () => {
  const root = makeWorkspace({ 'src/x.ts': 'export function hi() {\n  return 1\n}\n' })
  try {
    const read = runCli(root, ['read', '--path', 'src/x.ts', '--outline'])
    assert.equal(read.status, 0)
    const record = JSON.parse(readFileSync(join(root, '.deep9999-skill', 'runs.jsonl'), 'utf8').trim())
    assert.equal(record.exitCode, 0)
  } finally {
    removeWorkspace(root)
  }
})

test('CLI compiler subcommands are unavailable', () => {
  const root = makeWorkspace({})
  try {
    const commands = [
      ['compiler', 'set-mode', 'lightweight'],
      ['compiler', 'set-path', '--path', 'node_modules/typescript'],
      ['compiler', 'install']
    ]
    for (const args of commands) {
      const result = runCli(root, args)
      assert.equal(result.status, 1)
      assert.match(result.stderr, /未知命令：compiler/)
    }
  } finally {
    removeWorkspace(root)
  }
})

test('install script copies skill into project-scope target dirs without tests', () => {
  const root = makeWorkspace({})
  try {
    const result = spawnSync(
      process.execPath,
      [INSTALL_PATH, '--scope', 'project', '--root', root, '--target', 'codebuddy', '--force'],
      { encoding: 'utf8' }
    )
    assert.equal(result.status, 0, result.stderr)
    const dest = join(root, '.codebuddy', 'skills', 'd9coder')
    assert.ok(existsSync(join(dest, 'SKILL.md')))
    assert.ok(existsSync(join(dest, 'scripts', 'cli.mjs')))
    assert.ok(existsSync(join(dest, 'scripts', 'lib', 'patch.mjs')))
    assert.ok(existsSync(join(dest, 'scripts', 'vendor', 'tree-sitter', 'tree-sitter.wasm')))
    assert.equal(existsSync(join(dest, 'scripts', 'vendor', 'tree-sitter', 'grammars', 'tree-sitter-typescript.wasm')), false)
    assert.ok(existsSync(join(dest, 'scripts', 'vendor', 'tree-sitter', 'grammars', 'tree-sitter-java.wasm')))
    assert.ok(existsSync(join(dest, 'references', 'patch-protocol.md')))
    assert.equal(existsSync(join(dest, 'tests')), false)
    const health = spawnSync(process.execPath, [join(dest, 'scripts', 'cli.mjs'), 'version'], {
      encoding: 'utf8'
    })
    assert.equal(health.status, 0)
    assert.match(health.stdout.trim(), /^\d+\.\d+\.\d+$/)
  } finally {
    removeWorkspace(root)
  }
})

test('install --symbol chooses skill directory and rebrands SKILL.md', () => {
  const root = makeWorkspace({})
  try {
    const deep = spawnSync(
      process.execPath,
      [INSTALL_PATH, '--scope', 'project', '--root', root, '--target', 'both', '--force', '--symbol', 'deep9999'],
      { encoding: 'utf8' }
    )
    assert.equal(deep.status, 0, deep.stderr)
    for (const tool of ['.codebuddy', '.workbuddy']) {
      const dest = join(root, tool, 'skills', 'deep9999')
      assert.ok(existsSync(join(dest, 'SKILL.md')))
      const skillMd = readFileSync(join(dest, 'SKILL.md'), 'utf8')
      assert.match(skillMd, /^name:[ \t]*deep9999$/m)
      assert.match(skillMd, /^slug:[ \t]*deep9999$/m)
      assert.match(skillMd, /^displayName:[ \t]*Deep9999$/m)
      assert.match(skillMd, /~\/\.d9coder\/license\.enc/)
      const hook = spawnSync(process.execPath, [join(dest, 'scripts', 'hooks', 'session-priority.mjs')], {
        encoding: 'utf8',
        input: ''
      })
      assert.equal(hook.status, 0, hook.stderr)
      assert.match(hook.stdout, /技能 Deep9999 使用建议/)
      assert.match(hook.stdout, /一次性 scan/)
    }
    const plain = spawnSync(
      process.execPath,
      [INSTALL_PATH, '--scope', 'project', '--root', root, '--target', 'codebuddy', '--force', '--symbol', 'd9coder'],
      { encoding: 'utf8' }
    )
    assert.equal(plain.status, 0, plain.stderr)
    const plainSkillMd = readFileSync(join(root, '.codebuddy', 'skills', 'd9coder', 'SKILL.md'), 'utf8')
    assert.match(plainSkillMd, /^slug:[ \t]*d9coder$/m)
    assert.match(plainSkillMd, /^displayName:[ \t]*D9Coder$/m)
    const plainHook = spawnSync(
      process.execPath,
      [join(root, '.codebuddy', 'skills', 'd9coder', 'scripts', 'hooks', 'session-priority.mjs')],
      { encoding: 'utf8', input: '' }
    )
    assert.equal(plainHook.status, 0, plainHook.stderr)
    assert.match(plainHook.stdout, /技能 D9Coder 使用建议/)
    assert.match(plainHook.stdout, /一次性 scan/)
    const invalid = spawnSync(
      process.execPath,
      [INSTALL_PATH, '--scope', 'project', '--root', root, '--force', '--symbol', 'unknown'],
      { encoding: 'utf8' }
    )
    assert.equal(invalid.status, 1)
    assert.match(invalid.stderr, /--symbol 只能是 d9coder 或 deep9999/)
  } finally {
    removeWorkspace(root)
  }
})

test('install does not register CodeBuddy hooks', () => {
  const home = makeWorkspace({})
  const settings = join(home, '.codebuddy', 'settings.json')
  try {
    const result = spawnSync(process.execPath, [INSTALL_PATH, '--scope', 'user', '--force'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home }
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(existsSync(settings), false)
    assert.doesNotMatch(result.stdout + result.stderr, /hook/i)
  } finally {
    removeWorkspace(home)
  }
})

function dirSize(dir) {
  let bytes = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      bytes += dirSize(full)
    } else if (entry.isFile()) {
      bytes += statSync(full).size
    }
  }
  return bytes
}

function maxFileSize(dir) {
  let max = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      max = Math.max(max, maxFileSize(full))
    } else if (entry.isFile()) {
      max = Math.max(max, statSync(full).size)
    }
  }
  return max
}

test('SKILL.md frontmatter satisfies SkillHub publish metadata', () => {
  const md = readFileSync(join(HERE, '..', 'SKILL.md'), 'utf8')
  const match = md.match(/^---\n([\s\S]*?)\n---/)
  assert.ok(match)
  const frontmatter = match[1]
  for (const key of ['name', 'slug', 'displayName', 'version', 'summary', 'license', 'description']) {
    assert.match(frontmatter, new RegExp(`^${key}:[ \\t]*\\S`, 'm'), key)
  }
  assert.match(frontmatter, /^name:[ \t]*[a-z0-9-]+$/m)
  assert.match(frontmatter, /^slug:[ \t]*[a-z0-9-]+$/m)
  assert.match(frontmatter, /^version:[ \t]*\d+\.\d+\.\d+$/m)
})

test('package --stage creates both d9coder and deep9999 clean directories under SkillPay limits', () => {
  const root = makeWorkspace({})
  try {
    const stage = join(root, 'publish-stage')
    const result = spawnSync(process.execPath, [join(HERE, '..', 'scripts', 'package.mjs'), '--stage', stage], {
      encoding: 'utf8'
    })
    assert.equal(result.status, 0, result.stderr)
    for (const slug of ['d9coder', 'deep9999']) {
      const dir = join(stage, slug)
      assert.ok(existsSync(join(dir, 'SKILL.md')), slug)
      assert.equal(existsSync(join(dir, 'scripts', 'vendor', 'tree-sitter', 'grammars', 'tree-sitter-typescript.wasm')), false)
      assert.equal(existsSync(join(dir, 'scripts', 'vendor', 'tree-sitter', 'grammars', 'tree-sitter-java.wasm')), false)
      assert.ok(existsSync(join(dir, 'scripts', 'vendor', 'tree-sitter', 'wasm-text', 'tree-sitter-java.wasm.js')))
      assert.ok(existsSync(join(dir, 'scripts', 'vendor', 'tree-sitter', 'wasm-text', 'tree-sitter.wasm.js')))
      assert.ok(existsSync(join(dir, 'scripts', 'lib', 'wasm-text.mjs')))
      assert.ok(existsSync(join(dir, 'scripts', 'lib', 'js-outline-parser.mjs')))
      assert.equal(existsSync(join(dir, 'tests')), false)
      assert.equal(existsSync(join(dir, '.deep9999-skill')), false)
      assert.equal(existsSync(join(dir, 'scripts', 'vendor', 'tree-sitter', 'grammars', 'tree-sitter-objc.wasm')), false)
      assert.ok(existsSync(join(dir, 'scripts', 'vendor', 'tree-sitter', 'LICENSE.web-tree-sitter.txt')))
      assert.ok(existsSync(join(dir, 'scripts', 'vendor', 'tree-sitter', 'LICENSE.grammars.txt')))
      assert.equal(existsSync(join(dir, 'scripts', 'vendor', 'tree-sitter', 'LICENSE.web-tree-sitter')), false)
      assert.equal(existsSync(join(dir, 'scripts', 'vendor', 'tree-sitter', 'LICENSE.grammars')), false)
      assert.ok(existsSync(join(dir, 'scripts', 'lib', 'pay.mjs')))
      assert.ok(existsSync(join(dir, 'scripts', 'lib', 'license-crypto.mjs')))
      assert.equal(existsSync(join(dir, 'references', 'payment.md')), false)
      const skillMd = readFileSync(join(dir, 'SKILL.md'), 'utf8')
      assert.match(skillMd, new RegExp(`^slug:[ \\t]*${slug}$`, 'm'))
      assert.match(skillMd, new RegExp(`^name:[ \\t]*${slug}$`, 'm'))
      if (slug === 'deep9999') {
        assert.match(skillMd, /^displayName:[ \t]*Deep9999$/m)
        assert.match(skillMd, /^# Deep9999$/m)
        assert.match(skillMd, /~\/\.d9coder\/license\.enc/)
        assert.equal(/(?<!~\/\.)(?:d9coder|D9Coder)/.test(skillMd), false)
      } else {
        assert.match(skillMd, /^displayName:[ \t]*D9Coder$/m)
      }
      assert.doesNotMatch(skillMd, /0\.02 元\/次|patch-license|严禁总结/)
      assert.ok(maxFileSize(dir) <= 512 * 1024)
    }
    assert.match(result.stdout, /MB/)
    assert.ok(dirSize(stage) < 3 * 1024 * 1024 * 2)
  } finally {
    removeWorkspace(root)
  }
})

test('package produces two zips with distinct slug in deep9999 SKILL.md', () => {
  const root = makeWorkspace({})
  try {
    const outDir = join(root, 'out')
    const version = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8')).version
    const result = spawnSync(
      process.execPath,
      [join(HERE, '..', 'scripts', 'package.mjs'), '--out', outDir],
      { encoding: 'utf8' }
    )
    assert.equal(result.status, 0, result.stderr)
    const d9Zip = join(outDir, `d9coder-${version}.zip`)
    const deepZip = join(outDir, `deep9999-${version}.zip`)
    assert.ok(existsSync(d9Zip))
    assert.ok(existsSync(deepZip))
    const readFromZip = (zip, entry) => {
      const extracted = spawnSync('unzip', ['-p', zip, entry], { encoding: 'utf8' })
      assert.equal(extracted.status, 0, extracted.stderr)
      return extracted.stdout
    }
    assert.match(readFromZip(d9Zip, 'd9coder/SKILL.md'), /^slug:[ \t]*d9coder$/m)
    assert.match(readFromZip(deepZip, 'deep9999/SKILL.md'), /^slug:[ \t]*deep9999$/m)
    assert.match(readFromZip(deepZip, 'deep9999/SKILL.md'), /^name:[ \t]*deep9999$/m)
    assert.match(readFromZip(deepZip, 'deep9999/SKILL.md'), /^displayName:[ \t]*Deep9999$/m)
    assert.ok(readFromZip(deepZip, 'deep9999/scripts/cli.mjs').includes('D9Coder'))
  } finally {
    removeWorkspace(root)
  }
})

test('package --trae adds flat-root TRAE zips without changing default zips', () => {
  const root = makeWorkspace({})
  try {
    const outDir = join(root, 'out')
    const version = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8')).version
    const result = spawnSync(
      process.execPath,
      [join(HERE, '..', 'scripts', 'package.mjs'), '--out', outDir, '--trae'],
      { encoding: 'utf8' }
    )
    assert.equal(result.status, 0, result.stderr)
    for (const slug of ['d9coder', 'deep9999']) {
      const defaultZip = join(outDir, `${slug}-${version}.zip`)
      const traeZip = join(outDir, 'trae', `${slug}-${version}.zip`)
      assert.ok(existsSync(defaultZip))
      assert.ok(existsSync(traeZip))
      const entries = spawnSync('unzip', ['-Z1', traeZip], { encoding: 'utf8' })
      assert.equal(entries.status, 0, entries.stderr)
      const list = entries.stdout.split(/\r?\n/)
      assert.ok(list.includes('SKILL.md'), slug)
      assert.ok(list.includes('scripts/cli.mjs'), slug)
      assert.ok(list.includes('references/ops-probe.md'), slug)
      assert.equal(list.includes(`${slug}/SKILL.md`), false)
      const skillMd = spawnSync('unzip', ['-p', traeZip, 'SKILL.md'], { encoding: 'utf8' })
      assert.equal(skillMd.status, 0, skillMd.stderr)
      assert.match(skillMd.stdout, new RegExp(`^slug:[ \\t]*${slug}$`, 'm'))
    }
  } finally {
    removeWorkspace(root)
  }
})

test('installed skill falls back to lightweight parser when grammar is pruned', () => {
  const root = makeWorkspace({})
  try {
    const install = spawnSync(
      process.execPath,
      [INSTALL_PATH, '--scope', 'project', '--root', root, '--target', 'codebuddy', '--force'],
      { encoding: 'utf8' }
    )
    assert.equal(install.status, 0, install.stderr)
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'demo.rb'), 'def hello\n  1\nend\n', 'utf8')
    const dest = join(root, '.codebuddy', 'skills', 'd9coder')
    const result = spawnSync(
      process.execPath,
      [join(dest, 'scripts', 'cli.mjs'), 'read', '--root', root, '--path', 'src/demo.rb', '--outline'],
      { encoding: 'utf8' }
    )
    assert.equal(result.status, 0, result.stderr)
    assert.doesNotMatch(result.stdout, /内置语法包缺失/)
  } finally {
    removeWorkspace(root)
  }
})

test('qa-inspect recognizes skill load for both d9coder and deep9999 variants', () => {
  for (const name of ['d9coder', 'deep9999', 'D9Coder', 'Deep9999']) {
    const events = [
      { type: 'function_call', name: 'Skill', arguments: JSON.stringify({ skill: name }), callId: 'c1', timestamp: 2000 },
      { type: 'function_call_result', callId: 'c1', timestamp: 2001, status: 'completed', output: 'loaded' }
    ]
    const turn = {
      index: 1,
      startTs: 1000,
      events,
      user: { text: '修复代码', imageCount: 0, imagePaths: [] },
      injected: []
    }
    const result = buildTurn({}, turn, null, { available: false, entries: [] })
    assert.equal(result.diagnostics.skillLoaded, true, name)
    assert.equal(result.diagnostics.skillToolLoaded, true, name)
  }
})

test('qa-inspect counts skill CLI usage as loaded and flags missing Skill tool call', () => {
  const turn = (events) => ({
    index: 1,
    startTs: 1000,
    events,
    user: { text: '修复代码', imageCount: 0, imagePaths: [] },
    injected: []
  })
  const call = (name, args, callId, ts) => ({
    type: 'function_call',
    name,
    arguments: JSON.stringify(args),
    callId,
    timestamp: ts
  })
  const done = (callId, ts) => ({
    type: 'function_call_result',
    callId,
    timestamp: ts,
    status: 'completed',
    output: 'ok'
  })
  const runs = { available: false, entries: [] }

  const cliOnly = buildTurn(
    {},
    turn([
      call('Bash', { command: 'node /home/nhl/.codebuddy/skills/deep9999/scripts/cli.mjs patch --path a.mjs' }, 'c1', 2000),
      done('c1', 2001)
    ]),
    null,
    runs
  )
  assert.equal(cliOnly.diagnostics.skillLoaded, true)
  assert.equal(cliOnly.diagnostics.skillToolLoaded, false)
  assert.equal(cliOnly.diagnostics.skillCliUsed, true)

  const noSkill = buildTurn({}, turn([]), null, runs)
  assert.equal(noSkill.diagnostics.skillLoaded, false)
  assert.equal(noSkill.diagnostics.skillToolLoaded, false)
  assert.equal(noSkill.diagnostics.skillCliUsed, false)
})

test('qa-inspect parses dsh sessions with context injection and lowercase tools', () => {
  const root = makeWorkspace({})
  try {
    const file = join(root, 'session.v4.jsonl')
    const records = [
      { type: 'session', version: 4, id: 'session-demo', cwd: root, createdAt: 1000 },
      { type: 'turn/start', seq: 1, time: 1000, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: 2,
        time: 1000,
        data: { role: 'user', content: [{ type: 'text', text: '修复代码' }], source: { kind: 'user' } }
      },
      {
        type: 'user/message',
        seq: 3,
        time: 1001,
        data: {
          role: 'user',
          content: [{ type: 'text', text: '<system-reminder>\n当前目录\n</system-reminder>' }],
          source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'working-directory:current' }] }
        }
      },
      {
        type: 'user/message',
        seq: 4,
        time: 1002,
        data: {
          role: 'user',
          content: [{ type: 'text', text: '<system-reminder>\n技能\n</system-reminder>' }],
          source: { kind: 'skill-catalog', form: 'catalog', entries: [{ name: 'deep9999' }] }
        }
      },
      { type: 'session/title', seq: 5, time: 1003, data: { title: '修复代码', source: { kind: 'fallback' } } },
      { type: 'session/title', seq: 6, time: 1004, data: { title: '修复代码问题', source: { kind: 'provider' } } },
      { type: 'request/context', seq: 7, time: 1004, data: { model: 'deepseek-flash', contextWindow: 1048576 } },
      {
        type: 'assistant/message',
        seq: 8,
        time: 1100,
        data: {
          turn: 1,
          step: 1,
          message: {
            id: 'm1',
            role: 'assistant',
            content: [
              { type: 'reasoning', text: '先加载技能' },
              { type: 'tool-call', id: 'c1', name: 'skill', arguments: '{"name":"deep9999"}' }
            ]
          },
          usage: { inputTokens: 300, outputTokens: 20, cacheReadTokens: 1000, cacheWriteTokens: 0, totalTokens: 1320 }
        }
      },
      {
        type: 'tool/call',
        seq: 9,
        time: 1101,
        data: { turn: 1, step: 1, callId: 'c1', name: 'skill', arguments: '{"name":"deep9999"}' }
      },
      {
        type: 'tool/result',
        seq: 10,
        time: 1150,
        data: {
          turn: 1,
          step: 1,
          message: {
            role: 'tool',
            toolCallId: 'c1',
            isError: false,
            content: [{ type: 'text', text: '<skill_content name="deep9999">ok</skill_content>' }]
          }
        }
      },
      {
        type: 'assistant/message',
        seq: 11,
        time: 1200,
        data: {
          turn: 1,
          step: 2,
          message: {
            id: 'm2',
            role: 'assistant',
            content: [
              { type: 'reasoning', text: '开始扫描' },
              { type: 'tool-call', id: 'c2', name: 'bash', arguments: '{}' }
            ]
          },
          usage: { inputTokens: 50, outputTokens: 30, cacheReadTokens: 900, cacheWriteTokens: 0, totalTokens: 980 }
        }
      },
      {
        type: 'tool/call',
        seq: 12,
        time: 1201,
        data: {
          turn: 1,
          step: 2,
          callId: 'c2',
          name: 'bash',
          arguments: JSON.stringify({
            command: 'node /x/.dsh/skills/deep9999/scripts/cli.mjs scan --keywords "alpha"'
          })
        }
      },
      {
        type: 'tool/result',
        seq: 13,
        time: 1250,
        data: {
          turn: 1,
          step: 2,
          message: {
            role: 'tool',
            toolCallId: 'c2',
            isError: false,
            content: [{ type: 'text', text: 'scan ok' }]
          }
        }
      }
    ]
    writeFileSync(file, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`, 'utf8')
    const parsed = parseSession(file)
    assert.equal(parsed.id, 'demo')
    assert.equal(parsed.cwd, root)
    assert.equal(parsed.title, '修复代码问题')
    assert.deepEqual(parsed.models, ['deepseek-flash'])
    assert.equal(parsed.turns.length, 1)
    assert.equal(parsed.turns[0].user.text, '修复代码')
    assert.deepEqual(parsed.turns[0].injected.map((item) => item.kind), ['runtime-context', 'skill-catalog'])
    const built = buildTurn(parsed, parsed.turns[0], null, { available: false, entries: [] })
    assert.equal(built.diagnostics.skillLoaded, true)
    assert.equal(built.diagnostics.skillToolLoaded, true)
    assert.equal(built.diagnostics.scanFirst, true)
    assert.equal(built.diagnostics.scanKeywords, 'alpha')
    assert.equal(built.batches.length, 2)
    assert.equal(built.batches[0].token.prompt, 1300)
    assert.equal(built.tokens.steps, 2)
    assert.equal(built.tokens.prompt, 2250)
    assert.equal(built.tokens.cacheHit, 1900)
    assert.equal(built.tokens.cacheMiss, 350)
    assert.equal(built.tokens.completion, 50)
    assert.equal(built.tokens.total, 2300)
  } finally {
    removeWorkspace(root)
  }
})

test('different agent tools keep separate turn and grant cache without double consume', async () => {
  const root = makeWorkspace({ 'src/a.js': 'const alpha = 1\n' })
  const home = makeAuthHome()
  const server = await startAuthServer((body) => ({ json: trialJson(body?.userId) }))
  const base = { D9CODER_HOME: home, D9CODER_LICENSE_VERIFY_URL: server.url }
  const runAs = (agent) =>
    runCliAsync(root, ['scan', '--keywords', 'alpha'], {
      env: { ...base, D9CODER_AGENT_TOOL: agent }
    })
  try {
    const codebuddy = await runAs('codebuddy')
    assert.equal(codebuddy.status, 0, codebuddy.stderr)
    assert.equal(server.requests.length, 1)
    assert.equal(server.requests[0].body.agentTool, 'codebuddy')
    assert.equal(server.requests[0].body.skillVersion, getSkillVersion())
    assert.equal(server.requests[0].body.skillVariant, getSkillVariant())
    const codebuddyTurn = JSON.parse(
      readFileSync(join(home, '.d9coder', 'turn.codebuddy.json'), 'utf8')
    ).id

    const dsh = await runAs('dsh')
    assert.equal(dsh.status, 0, dsh.stderr)
    assert.equal(server.requests.length, 2)
    assert.equal(server.requests[1].body.agentTool, 'dsh')
    const dshTurn = JSON.parse(readFileSync(join(home, '.d9coder', 'turn.dsh.json'), 'utf8')).id
    assert.notEqual(dshTurn, codebuddyTurn)
    assert.equal(
      JSON.parse(readFileSync(join(home, '.d9coder', 'turn.json'), 'utf8')).agentTool,
      'dsh'
    )

    const dshAgain = await runAs('dsh')
    assert.equal(dshAgain.status, 0, dshAgain.stderr)
    assert.equal(server.requests.length, 2)

    const codebuddyAgain = await runAs('codebuddy')
    assert.equal(codebuddyAgain.status, 0, codebuddyAgain.stderr)
    assert.equal(server.requests.length, 2)
    assert.equal(
      JSON.parse(readFileSync(join(home, '.d9coder', 'turn.codebuddy.json'), 'utf8')).id,
      codebuddyTurn
    )

    const workbuddy = await runAs('workbuddy')
    assert.equal(workbuddy.status, 0, workbuddy.stderr)
    assert.equal(server.requests.length, 3)
    assert.equal(server.requests[2].body.agentTool, 'workbuddy')
    assert.equal(existsSync(join(home, '.d9coder', 'turn.workbuddy.json')), true)
    assert.equal(existsSync(join(home, '.d9coder', 'patch-grant.workbuddy.json')), true)

    const codebuddyLast = await runAs('codebuddy')
    assert.equal(codebuddyLast.status, 0, codebuddyLast.stderr)
    assert.equal(server.requests.length, 3)
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
    removeWorkspace(root)
  }
})

function runCliAsync(root, args, options = {}) {
  const env = { ...process.env, DEEP9999_SKILL_ROOT: '', ...(options.env ?? {}) }
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args, '--root', root], { env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

async function startAuthServer(handler) {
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

function makeAuthHome() {
  const home = mkdtempSync(join(tmpdir(), 'd9coder-cli-auth-'))
  mkdirSync(join(home, '.d9coder'), { recursive: true })
  return home
}

function trialJson(userId) {
  const payload = Buffer.from(JSON.stringify({
    v: 2,
    licenseType: 'trial',
    free: true,
    userId,
    remaining: 9,
    issuedAt: new Date().toISOString()
  })).toString('base64url')
  return { license: { payload, signature: 'test-signature' }, usage: { userId, free: { remaining: 9 } } }
}

test('CLI entry blocks core commands and offers buyout or system tools when free quota is exhausted', async () => {
  const root = makeWorkspace({ 'src/a.js': 'const alpha = 1\n' })
  const home = makeAuthHome()
  const server = await startAuthServer((body) => {
    if (body?.intent === 'verify') {
      return { json: { usage: { free: { remaining: 0 } } } }
    }
    return { status: 402, json: { message: '免费体验次数已用完' } }
  })
  const env = { D9CODER_HOME: home, D9CODER_LICENSE_VERIFY_URL: server.url }
  try {
    for (const args of [
      ['scan', '--keywords', 'alpha'],
      ['read', '--path', 'src/a.js', '--outline'],
      ['patch', '--path', 'src/a.js', '--range', 'range[1,1]', '--edits', '[]']
    ]) {
      const result = await runCliAsync(root, args, { env })
      assert.equal(result.status, 1, args.join(' '))
      assert.match(result.stdout, /授权提示/)
      assert.match(result.stdout, /请先让用户选择/)
      assert.match(result.stdout, /HTTP 402/)
      assert.match(result.stdout, /pay request/)
      assert.match(result.stdout, /改用系统工具/)
    }
    assert.ok(server.requests.length >= 1)
    assert.ok(server.requests.every((r) => r.body?.intent === 'consume'))

    for (const args of [['help'], ['version'], ['filters'], ['license']]) {
      const result = await runCliAsync(root, args, { env })
      assert.equal(result.status, 0, args.join(' '))
    }
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
    removeWorkspace(root)
  }
})

test('CLI entry reports usage once per turn even without hook and skips network when licensed', async () => {
  const root = makeWorkspace({ 'src/a.js': 'const alpha = 1\n' })
  const home = makeAuthHome()
  const server = await startAuthServer((body) => ({ json: trialJson(body?.userId) }))
  const env = { D9CODER_HOME: home, D9CODER_LICENSE_VERIFY_URL: server.url, D9CODER_AGENT_TOOL: 'workbuddy' }
  try {
    const scan = await runCliAsync(root, ['scan', '--keywords', 'alpha'], { env })
    assert.equal(scan.status, 0, scan.stderr)
    const read = await runCliAsync(root, ['read', '--path', 'src/a.js', '--outline'], { env })
    assert.equal(read.status, 0, read.stderr)
    assert.equal(server.requests.length, 1)
    assert.equal(server.requests[0].body.intent, 'consume')
    assert.equal(server.requests[0].body.agentTool, 'workbuddy')
    assert.equal(server.requests[0].body.skillVersion, getSkillVersion())
    assert.equal(server.requests[0].body.skillVariant, getSkillVariant())
    assert.match(server.requests[0].body.userId, /^d9c-[0-9a-f]{32}$/)
    assert.equal(existsSync(join(home, '.d9coder', 'turn.json')), true)
    assert.equal(existsSync(join(home, '.d9coder', 'patch-grant.json')), true)

    writeTestLicense(home)
    const licensed = await runCliAsync(root, ['scan', '--keywords', 'alpha'], { env })
    assert.equal(licensed.status, 0, licensed.stderr)
    assert.equal(server.requests.length, 1)
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
    removeWorkspace(root)
  }
})
