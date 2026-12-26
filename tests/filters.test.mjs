import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadOrCreateFilters, makeFilterMatcher, filtersPath } from '../scripts/lib/filters.mjs'
import { makeWorkspace, removeWorkspace } from './helpers.mjs'

function baseFiles() {
  const files = {
    'package.json': '{"name":"fixture"}',
    'src/app.js': 'export const a = 1\n',
    'node_modules/pkg/index.js': 'module.exports = 1\n',
    'node_modules/pkg/lib/util.js': 'module.exports = 2\n',
    'dist/bundle.js': 'console.log(1)\n',
    'build/out.js': 'console.log(2)\n',
    'out-old/legacy.js': 'console.log(3)\n',
    '.hidden/secret.js': 'secret\n',
    '.github/workflows/ci.yml': 'name: ci\n',
    'logs/app.log': 'log\n',
    '.gitignore': 'logs\n'
  }
  for (let index = 0; index < 25; index++) {
    files[`generated/chunk-${index}.js`] = `export const c${index} = ${index}\n`
    if (index < 3) {
      files[`generated/chunk-${index}.map`] = '{}'
    }
  }
  return files
}

test('filters config is generated to state dir and excludes expected dirs', () => {
  const root = makeWorkspace(baseFiles())
  try {
    const config = loadOrCreateFilters(root)
    assert.equal(existsSync(filtersPath(root)), true)
    const saved = JSON.parse(readFileSync(filtersPath(root), 'utf8'))
    assert.equal(saved.version, 1)
    assert.equal(saved.fingerprint, config.fingerprint)
    const excluded = config.excludes.map((item) => item.path)
    for (const dir of ['node_modules', 'dist', 'build', 'out-old', '.hidden', 'generated', 'logs', '.deep9999-skill']) {
      assert.ok(excluded.includes(dir), `expected excluded: ${dir}`)
    }
    assert.ok(!excluded.includes('src'))
    assert.ok(!excluded.includes('.github'))
    const matcher = makeFilterMatcher(config)
    assert.equal(matcher.isExcluded('node_modules/pkg/index.js', false), true)
    assert.equal(matcher.isExcluded('src/app.js', false), false)
    assert.equal(matcher.isExcluded('generated/chunk-1.js', false), true)
    const reasons = Object.fromEntries(config.excludes.map((item) => [item.path, item.source]))
    assert.equal(reasons['logs'], 'gitignore')
    assert.equal(reasons['generated'], 'artifact')
    assert.equal(reasons['.hidden'], 'dot')
  } finally {
    removeWorkspace(root)
  }
})

test('includes from .deep9999 override excludes; extraExcludes are preserved', () => {
  const root = makeWorkspace({
    ...baseFiles(),
    '.deep9999': '# comment\nnode_modules/pkg\n'
  })
  try {
    const first = loadOrCreateFilters(root)
    assert.deepEqual(first.includes, ['node_modules/pkg'])
    const matcher = makeFilterMatcher(first)
    assert.equal(matcher.isExcluded('node_modules/pkg/index.js', false), false)
    assert.equal(matcher.isExcluded('node_modules/other/index.js', false), true)
    assert.equal(matcher.isExcluded('node_modules', true), false)

    const file = filtersPath(root)
    const edited = JSON.parse(readFileSync(file, 'utf8'))
    edited.extraExcludes = ['src']
    edited.includes = ['node_modules/pkg']
    // 强制 fingerprint 重算，保留 extraExcludes
    delete edited.fingerprint
    writeFileSync(file, JSON.stringify(edited))
    const second = loadOrCreateFilters(root, { refresh: true })
    assert.deepEqual(second.extraExcludes, ['src'])
    const matcher2 = makeFilterMatcher(second)
    assert.equal(matcher2.isExcluded('src/app.js', false), true)
  } finally {
    removeWorkspace(root)
  }
})

test('filters fingerprint changes when new directory appears', () => {
  const root = makeWorkspace({ 'src/a.js': 'a', 'package.json': '{}' })
  try {
    const first = loadOrCreateFilters(root)
    mkdirSync(join(root, '.newhidden'))
    const second = loadOrCreateFilters(root)
    assert.notEqual(first.fingerprint, second.fingerprint)
    assert.ok(second.excludes.some((item) => item.path === '.newhidden'))
  } finally {
    removeWorkspace(root)
  }
})

test('noFiltersWrite does not create config file', () => {
  const root = makeWorkspace({ 'src/a.js': 'a' })
  try {
    const config = loadOrCreateFilters(root, { write: false })
    assert.ok(config.excludes.some((item) => item.path === '.deep9999-skill'))
    assert.equal(existsSync(filtersPath(root)), false)
  } finally {
    removeWorkspace(root)
  }
})
