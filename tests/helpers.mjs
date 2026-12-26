import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const CLI_PATH = join(HERE, '..', 'scripts', 'cli.mjs')

// 测试用独立授权家目录：避免任何测试读写真实 ~/.d9coder；不依赖真实本机授权文件。
const TEST_HOME = mkdtempSync(join(tmpdir(), 'd9coder-home-'))
process.env.D9CODER_HOME = TEST_HOME
// 测试统一标记为隔离/测试模式：默认禁止任何线上请求，杜绝测试数据污染真实数据；
// 需要模拟联网的测试在 options.env 中显式覆盖为本地 mock 服务（仅允许 127.0.0.1 / localhost）。
process.env.D9CODER_TEST_MODE = '1'
process.env.D9CODER_LICENSE_VERIFY_URL = 'http://127.0.0.1:1/api/public/usage/count'
process.env.D9CODER_BETA_URL = 'http://127.0.0.1:1/api/public/usage/beta'

const TEST_LICENSE_KEY = createHash('sha256').update('d9coder-local-license-v2-2026').digest()

/** 在独立测试 HOME 下写入合法永久授权，测试不依赖真实本机授权文件。 */
export function writeTestLicense(homeDir, overrides = {}) {
  const dir = join(homeDir, '.d9coder')
  mkdirSync(dir, { recursive: true })
  const payload = {
    v: 1,
    licenseType: 'permanent',
    userId: 'd9c-test-license',
    tradeNo: 'TEST-TRADE-1',
    outTradeNo: 'TEST-OUT-1',
    signature: 'test-signature',
    issuedAt: new Date().toISOString(),
    ...overrides
  }
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', TEST_LICENSE_KEY, iv)
  const encrypted = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')), cipher.final()])
  writeFileSync(join(dir, 'license.enc'), Buffer.concat([iv, cipher.getAuthTag(), encrypted]))
  return join(dir, 'license.enc')
}

writeTestLicense(TEST_HOME)

export function makeWorkspace(files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'deep9999-skill-'))
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
  return root
}

export function removeWorkspace(root) {
  rmSync(root, { recursive: true, force: true })
}

export function runCli(root, args, options = {}) {
  const env = {
    ...process.env,
    DEEP9999_SKILL_ROOT: '',
    DEEP9999_SKILL_DEBUG: '',
    DEEP9999_SKILL_RUN_LOG: '',
    DEEP9999_SKILL_TS_PATH: '',
    DEEP9999_SKILL_AUX_BASE_URL: '',
    DEEP9999_SKILL_AUX_MODEL: '',
    DEEP9999_SKILL_AUX_API_KEY: '',
    DEEP9999_RUNTIME_EVIDENCE: '',
    ...(options.env ?? {})
  }
  return spawnSync(process.execPath, [CLI_PATH, ...args, '--root', root], {
    encoding: 'utf8',
    input: options.input,
    env,
    timeout: 30000
  })
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function makeFakeTypeScript(dir) {
  const tsDir = join(dir, 'node_modules', 'typescript')
  mkdirSync(tsDir, { recursive: true })
  writeFileSync(
    join(tsDir, 'package.json'),
    JSON.stringify({ name: 'typescript', version: '0.0.0-fake', main: 'index.js' }),
    'utf8'
  )
  writeFileSync(
    join(tsDir, 'index.js'),
    'module.exports = { ScriptKind: {}, ScriptTarget: {}, createSourceFile() { return { statements: [] } } }\n',
    'utf8'
  )
  return tsDir
}
