import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import {
  buildDownloadUrl,
  extractZip,
  installOne,
  parseSpec,
  readZipEntries
} from '../tools/skillhub-install.mjs'

function makeStoredZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.from(content)
    const nameBuf = Buffer.from(name)
    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(local, 30)
    locals.push(local, data)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(crc32(data), 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)
    centrals.push(central)
    offset += local.length + data.length
  }
  const centralBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(Object.keys(entries).length, 8)
  eocd.writeUInt16LE(Object.keys(entries).length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuf, eocd])
}

test('parseSpec supports slug, @namespace/slug and slug@version', () => {
  assert.deepEqual(parseSpec('d9coder'), { slug: 'd9coder', namespace: undefined, version: undefined })
  assert.deepEqual(parseSpec('@alice/payment-sdk'), { slug: 'payment-sdk', namespace: 'alice', version: undefined })
  assert.deepEqual(parseSpec('d9coder@1.0.10'), { slug: 'd9coder', namespace: undefined, version: '1.0.10' })
  assert.deepEqual(parseSpec('@alice/payment-sdk@2.0.0'), { slug: 'payment-sdk', namespace: 'alice', version: '2.0.0' })
  assert.throws(() => parseSpec('../etc'))
  assert.throws(() => parseSpec('  '))
})

test('buildDownloadUrl points at the install/download API instead of raw zip', () => {
  const url = buildDownloadUrl('https://lightmake.site', { slug: 'd9coder', namespace: 'alice' }, '1.0.10')
  assert.equal(url, 'https://lightmake.site/api/v1/download?slug=d9coder&namespace=alice&version=1.0.10')
})

test('extractZip writes entries and rejects path traversal', () => {
  const zip = makeStoredZip({ 'SKILL.md': '# hi', 'scripts/a.txt': 'a', '../escape.txt': 'bad' })
  const names = readZipEntries(zip).map((e) => e.name)
  assert.deepEqual(names.sort(), ['SKILL.md', 'scripts/a.txt'])
  const root = mkdtempSync(join(tmpdir(), 'skillhub-zip-'))
  try {
    assert.equal(extractZip(zip, root), 2)
    assert.equal(readFileSync(join(root, 'SKILL.md'), 'utf8'), '# hi')
    assert.equal(readFileSync(join(root, 'scripts', 'a.txt'), 'utf8'), 'a')
    assert.equal(existsSync(join(root, '..', 'escape.txt')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('installOne installs via download API, skips duplicate and re-installs with force', async () => {
  const zip = makeStoredZip({ 'SKILL.md': '---\nname: demo\n---\n', '_meta.json': '{}', 'scripts/run.mjs': 'console.log(1)' })
  const hits = []
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/api/v1/skills/demo') {
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          slug: 'demo',
          namespace: { handle: 'alice', canonicalName: '@alice/demo' },
          latestVersion: { version: '1.2.3' },
          skill: {
            displayName: 'Demo Skill',
            iconUrl: `http://127.0.0.1:${server.address().port}/icon.png`,
            labels: { pricing_type: 'free' },
            summary: 'demo en',
            summary_zh: '演示技能',
            stats: { downloads: 42 }
          }
        })
      )
      return
    }
    if (url.pathname === '/api/v1/download') {
      hits.push(url.search)
      res.setHeader('content-type', 'application/zip')
      res.end(zip)
      return
    }
    if (url.pathname === '/icon.png') {
      res.setHeader('content-type', 'image/png')
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      return
    }
    res.statusCode = 404
    res.end('not found')
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${server.address().port}`
  const root = mkdtempSync(join(tmpdir(), 'skillhub-install-'))
  try {
    const first = await installOne({ slug: 'demo', namespace: 'alice' }, { base, dir: root, force: false, dryRun: false })
    assert.equal(first.status, 'installed')
    assert.equal(first.version, '1.2.3')
    assert.equal(hits.length, 1)
    assert.equal(hits[0], '?slug=demo&namespace=alice&version=1.2.3')
    const dir = join(root, 'demo__skillhub')
    assert.equal(readFileSync(join(dir, 'SKILL.md'), 'utf8'), '---\nname: demo\n---\n')
    const meta = JSON.parse(readFileSync(join(dir, '_skillhub_meta.json'), 'utf8'))
    assert.equal(meta.slug, 'demo')
    assert.equal(meta.source, 'skillhub')
    assert.equal(meta.canonicalName, '@alice/demo')
    assert.equal(meta.namespace, 'alice')
    assert.equal(meta.description_zh, '演示技能')
    assert.equal(meta.installs, 42)
    assert.ok(existsSync(join(dir, '_icon.png')))

    const second = await installOne({ slug: 'demo', namespace: 'alice' }, { base, dir: root, force: false, dryRun: false })
    assert.equal(second.status, 'skipped')
    assert.equal(hits.length, 1)

    const forced = await installOne({ slug: 'demo', namespace: 'alice' }, { base, dir: root, force: true, dryRun: false })
    assert.equal(forced.status, 'updated')
    assert.equal(hits.length, 2)
  } finally {
    server.close()
    rmSync(root, { recursive: true, force: true })
  }
})
