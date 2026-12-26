import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SKILL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

export function normalizeSkillVersion(raw) {
  if (typeof raw !== 'string') {
    return ''
  }
  return raw
    .trim()
    .replace(/[^0-9A-Za-z.+_-]+/g, '')
    .slice(0, 32)
}

/** 读取当前 Skill 的 package.json 版本号，随上报上传，便于服务端区分客户端版本。 */
export function getSkillVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(SKILL_ROOT, 'package.json'), 'utf8'))
    const version = normalizeSkillVersion(String(pkg?.version ?? ''))
    if (version) {
      return version
    }
  } catch {
    // 读取失败时回退 unknown，不影响上报
  }
  return 'unknown'
}

export function normalizeSkillVariant(raw) {
  if (typeof raw !== 'string') {
    return ''
  }
  const value = raw.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '')
  if (!value) {
    return ''
  }
  if (value === 'deepseek' || value === 'deepseek-harness' || value === 'deepseek_harness') {
    return 'deep9999'
  }
  return value.slice(0, 32)
}

function readFrontmatterField(raw, key) {
  const frontmatter = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? ''
  return frontmatter.match(new RegExp(`^${key}:[ \\t]*(.+)$`, 'm'))?.[1]?.trim() ?? ''
}

/** 读取指定技能目录的变体标识（SKILL.md frontmatter 的 slug / name，如 d9coder 或 deep9999）。 */
export function readSkillVariant(root) {
  try {
    const raw = readFileSync(join(root, 'SKILL.md'), 'utf8')
    const variant = normalizeSkillVariant(readFrontmatterField(raw, 'slug') || readFrontmatterField(raw, 'name'))
    if (variant) {
      return variant
    }
  } catch {
    // 读取失败时回退 unknown，不影响上报
  }
  return 'unknown'
}

export function getSkillVariant() {
  return readSkillVariant(SKILL_ROOT)
}
