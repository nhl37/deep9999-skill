import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runStructure } from '../scripts/lib/structure.mjs'
import { makeWorkspace, removeWorkspace, runCli } from './helpers.mjs'

function structureFixture() {
  return {
    'src/a.js': 'export const a = 1\n',
    'src/b.js': 'export const b = 2\n',
    'src/nested/c.js': 'export const c = 3\n',
    'tests/a.test.js': 'export const test = 1\n',
    'node_modules/pkg/index.js': 'module.exports = 1\n',
    'dist/app.js': 'var x = 1\n',
    'README.md': '# demo\n'
  }
}

test('structure renders filtered tree with depth folding and pagination', () => {
  const root = makeWorkspace(structureFixture())
  try {
    const tree = runStructure(root, {})
    assert.match(tree, /^项目文件清单（项目根）：共 \d+ 行，返回第 1-\d+ 行\n--------------------\n\.\/\n/)
    assert.match(tree, /\n {2}src\/\n {4}nested\/ \(1 个文件：c\.js\)\n {4}a\.js\n {4}b\.js/)
    assert.match(tree, /\n {2}tests\/\n {4}a\.test\.js/)
    assert.match(tree, /\n {2}README\.md/)
    assert.match(tree, /只展开到第 2 层/)
    assert.doesNotMatch(tree, /node_modules|dist\/|\.deep9999-skill/)

    const full = runStructure(root, { depth: 0 })
    assert.match(full, /\n {4}nested\/\n {6}c\.js/)
    assert.doesNotMatch(full, /只展开到第/)

    const scoped = runStructure(root, { path: 'src', depth: 1 })
    assert.match(scoped, /^项目文件清单（src）：/)
    assert.match(scoped, /\nsrc\/\n {2}nested\/ \(1 个文件：c\.js\)\n {2}a\.js\n {2}b\.js/)
    assert.doesNotMatch(scoped, /README\.md/)

    const fileScoped = runStructure(root, { path: 'src/a.js' })
    assert.match(fileScoped, /\na\.js$/)
    assert.doesNotMatch(fileScoped, /b\.js/)

    const page = runStructure(root, { depth: 0, offset: 1, limit: 2 })
    assert.match(page, /返回第 2-3 行/)
    assert.match(page, /还有 \d+ 行，可继续指定 offset=3/)
  } finally {
    removeWorkspace(root)
  }
})

test('structure reports missing path and CLI alias works', () => {
  const root = makeWorkspace(structureFixture())
  try {
    const missing = runStructure(root, { path: 'nope' })
    assert.match(missing, /没有找到 目录 nope/)
    const viaAlias = runCli(root, ['get_project_structure', '--path', 'src', '--depth', '1', '--no-run-log'])
    assert.equal(viaAlias.status, 0, viaAlias.stderr)
    assert.match(viaAlias.stdout, /项目文件清单（src）/)
    assert.match(viaAlias.stdout, /a\.js/)
  } finally {
    removeWorkspace(root)
  }
})
