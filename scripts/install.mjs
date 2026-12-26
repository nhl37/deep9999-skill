#!/usr/bin/env node
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { optBool, optString, parseCli } from './lib/args.mjs'
import { applyVariantBranding, copySkillItems, VARIANT_SYMBOLS } from './lib/package-files.mjs'

const SOURCE = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function resolveSymbol(options) {
  const raw = options.symbol ?? options.name ?? options.slug
  if (raw === true) {
    throw new Error('参数 --symbol 需要一个值')
  }
  const symbol = raw === undefined ? 'd9coder' : String(raw)
  if (!VARIANT_SYMBOLS.includes(symbol)) {
    throw new Error(`--symbol 只能是 ${VARIANT_SYMBOLS.join(' 或 ')}`)
  }
  return symbol
}

function resolveTargets(options, symbol) {
  const target = optString(options, 'target', 'both')
  const scope = optString(options, 'scope', 'user')
  const workspace = resolve(optString(options, 'root', process.cwd()))
  const names = target === 'both' ? ['codebuddy', 'workbuddy'] : [target]
  for (const name of names) {
    if (name !== 'codebuddy' && name !== 'workbuddy') {
      throw new Error('--target 只能是 both、codebuddy 或 workbuddy')
    }
  }
  if (scope !== 'user' && scope !== 'project') {
    throw new Error('--scope 只能是 user 或 project')
  }
  return names.map((name) => {
    const homeDir = name === 'codebuddy' ? '.codebuddy' : '.workbuddy'
    const base = scope === 'user' ? join(homedir(), homeDir) : join(workspace, homeDir)
    return join(base, 'skills', symbol)
  })
}

function installInto(dest, force, symbol) {
  if (existsSync(dest)) {
    if (!force) {
      throw new Error(`目标已存在：${dest}（加 --force 覆盖）`)
    }
    rmSync(dest, { recursive: true, force: true })
  }
  mkdirSync(dest, { recursive: true })
  copySkillItems(SOURCE, dest)
  applyVariantBranding(join(dest, 'SKILL.md'), symbol)
  if (existsSync(join(dest, 'scripts'))) {
    writeFileSync(join(dest, 'scripts', '.release'), 'release\n', 'utf8')
  }
}

const { options } = parseCli(process.argv.slice(2))
try {
  const symbol = resolveSymbol(options)
  const force = optBool(options, 'force', false)
  const targets = resolveTargets(options, symbol)
  for (const dest of targets) {
    installInto(dest, force, symbol)
    process.stdout.write(`已安装：${dest}\n`)
  }
} catch (error) {
  process.stderr.write(`错误：${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
