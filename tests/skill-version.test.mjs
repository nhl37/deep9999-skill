import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  getSkillVariant,
  getSkillVersion,
  normalizeSkillVariant,
  normalizeSkillVersion,
  readSkillVariant
} from '../scripts/lib/skill-version.mjs'

test('normalizeSkillVersion keeps version characters and trims length', () => {
  assert.equal(normalizeSkillVersion(' 1.0.6 '), '1.0.6')
  assert.equal(normalizeSkillVersion('v1.0.6-beta+build1'), 'v1.0.6-beta+build1')
  assert.equal(normalizeSkillVersion('1.0 6/测试'), '1.06')
  assert.equal(normalizeSkillVersion('x'.repeat(40)).length, 32)
  assert.equal(normalizeSkillVersion('   '), '')
  assert.equal(normalizeSkillVersion(null), '')
})

test('getSkillVersion reads package.json version', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(getSkillVersion(), pkg.version)
})

test('skill variant distinguishes d9coder and deep9999 variants', () => {
  assert.equal(getSkillVariant(), 'd9coder')
  assert.equal(normalizeSkillVariant('DeepSeek'), 'deep9999')
  assert.equal(normalizeSkillVariant(' deep9999 '), 'deep9999')
  assert.equal(normalizeSkillVariant('D9Coder'), 'd9coder')
  assert.equal(normalizeSkillVariant('  '), '')

  const root = mkdtempSync(join(tmpdir(), 'd9coder-variant-'))
  try {
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'SKILL.md'), '---\nname: deep9999\nslug: deep9999\ndisplayName: Deep9999\n---\n', 'utf8')
    assert.equal(readSkillVariant(root), 'deep9999')
    writeFileSync(join(root, 'SKILL.md'), '---\nname: d9coder\nslug: d9coder\n---\n', 'utf8')
    assert.equal(readSkillVariant(root), 'd9coder')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
