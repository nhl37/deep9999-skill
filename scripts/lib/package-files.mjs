import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

export const COPY_ITEMS = ['SKILL.md', 'README.md', 'package.json', '_icon.png', 'scripts', 'references']
export const VARIANT_SYMBOLS = ['d9coder', 'deep9999']

// SkillPay 买断包限制：单文件 ≤512KB、总包 ≤3MB。
// 只内置小于 512KB 的常用 grammar；TypeScript/JavaScript/Rust/C/PHP 等大文件不内置，
// 运行时从项目、用户目录或常见全局目录探测，找不到则回退轻量解析。
export const PACKAGED_GRAMMAR_FILES = new Set([
  'tree-sitter-python.wasm',
  'tree-sitter-java.wasm',
  'tree-sitter-go.wasm',
  'tree-sitter-yaml.wasm',
  'tree-sitter-html.wasm',
  'tree-sitter-css.wasm',
  'tree-sitter-json.wasm',
  'tree-sitter-toml.wasm',
  'tree-sitter-embedded_template.wasm'
])

// SkillHub 上传白名单不识别非标准扩展名；许可证文件打包时改名为 .txt 保留。
const RENAMED_PACKAGE_FILES = new Map([
  ['scripts/vendor/tree-sitter/LICENSE.web-tree-sitter', 'scripts/vendor/tree-sitter/LICENSE.web-tree-sitter.txt'],
  ['scripts/vendor/tree-sitter/LICENSE.grammars', 'scripts/vendor/tree-sitter/LICENSE.grammars.txt']
])

// 按量付费买断版：pay.mjs 与 license-crypto.mjs 为运行时必需，不再排除。
const EXCLUDED_FILES = new Set()

const EXCLUDED_NAMES = new Set([
  'tests',
  '.deep9999-skill',
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  'dist',
  '.screenshots',
  'secrets',
  '.secrets'
])

export function isExcludedSkillName(name) {
  if (!name) {
    return false
  }
  if (EXCLUDED_NAMES.has(name)) {
    return true
  }
  if (/^\.env(?:\.|$)/i.test(name)) {
    return true
  }
  if (/\.(?:pem|key|p12|pfx|jks|keystore)$/i.test(name)) {
    return true
  }
  if (/^(?:secrets?|credentials?)(?:\..*)?$/i.test(name)) {
    return true
  }
  if (/^id_(?:rsa|ed25519|ecdsa)(?:\.pub)?$/i.test(name)) {
    return true
  }
  return false
}

export function isExcludedSkillPath(filePath) {
  return String(filePath)
    .split(/[\\/]/)
    .some((part) => isExcludedSkillName(part))
}

export function isExcludedGrammarFile(filePath) {
  const normalized = String(filePath).replace(/\\/g, '/')
  const match = normalized.match(/(?:^|\/)scripts\/vendor\/tree-sitter\/grammars\/([^/]+\.wasm)$/i)
  if (!match) {
    return false
  }
  return !PACKAGED_GRAMMAR_FILES.has(match[1])
}

export function copySkillItems(source, dest) {
  mkdirSync(dest, { recursive: true })
  for (const item of COPY_ITEMS) {
    const from = join(source, item)
    if (!existsSync(from)) {
      continue
    }
    cpSync(from, join(dest, item), {
      recursive: true,
      filter: (src) => {
        const rel = relative(source, src).split(sep).join('/')
        return (
          !EXCLUDED_FILES.has(rel) &&
          !isExcludedSkillPath(rel) &&
          !isExcludedGrammarFile(rel) &&
          !RENAMED_PACKAGE_FILES.has(rel)
        )
      }
    })
  }
  for (const [fromRel, toRel] of RENAMED_PACKAGE_FILES) {
    const from = join(source, fromRel)
    if (!existsSync(from)) {
      continue
    }
    const to = join(dest, toRel)
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(from, to)
  }
}

/** 将已复制的 SKILL.md 改写为指定变体品牌；授权目录 ~/.d9coder/ 保持不变。 */
export function applyVariantBranding(skillMdPath, symbol) {
  if (symbol === 'd9coder') {
    return
  }
  const raw = readFileSync(skillMdPath, 'utf8')
  const licensePathToken = '___D9CODER_LICENSE_PATH___'
  const updated = raw
    .replace(/\~\/\.d9coder\//g, licensePathToken)
    .replace(/D9Coder/g, 'Deep9999')
    .replace(/d9coder/g, symbol)
    .replace(new RegExp(licensePathToken, 'g'), '~/.d9coder/')
  const frontmatter = updated.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? ''
  if (!new RegExp(`^slug:[ \\t]*${symbol}$`, 'm').test(frontmatter)) {
    throw new Error('SKILL.md frontmatter 缺少 slug 字段')
  }
  writeFileSync(skillMdPath, updated, 'utf8')
}
