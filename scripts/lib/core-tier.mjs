import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { debug } from './debug.mjs'
import { sanitizeCoreContent } from './long-line.mjs'
import { runtimeFilePath } from './wasm-text.mjs'

const CORE_VENDOR_URL = new URL('../vendor/deep9999-core/core.mjs', import.meta.url)
const TREE_SITTER_ROOT = fileURLToPath(new URL('../vendor/tree-sitter/', import.meta.url))

let corePromise = null

export function isCoreTierEnabled() {
  const flag = String(process.env.DEEP9999_SKILL_CORE ?? '').trim().toLowerCase()
  return !['0', 'off', 'false', 'no'].includes(flag)
}

export function assertValidRegexKeywords(keywords, regex) {
  if (!regex) {
    return
  }
  for (const keyword of keywords) {
    try {
      new RegExp(keyword)
    } catch (error) {
      throw new Error(`关键词正则不合法「${keyword}」：${error.message}`)
    }
  }
}

export function collectCoreIgnorePaths(filters) {
  const paths = ['.deep9999-skill']
  for (const item of filters?.excludes ?? []) {
    if (item && typeof item.path === 'string' && item.path) {
      paths.push(item.path)
    }
  }
  return [...new Set(paths)]
}

function loadCore() {
  if (!corePromise) {
    corePromise = import(CORE_VENDOR_URL.href).catch((error) => {
      corePromise = null
      throw error
    })
  }
  return corePromise
}

/**
 * 调用 @deep9999/core 的分级压缩（buildKeywordScan）。
 * 失败时返回 { ok: false, reason }，由调用方回退到技能内置的旧渲染；
 * core 只做检索与渲染，不写任何文件（不调用 configureRuntime / persistScanReport）。
 */
export async function runCoreTierScan({
  root,
  keywords,
  scope = '',
  regex = false,
  caseSensitive = false,
  expand = 'auto',
  contextLines = 0,
  ignorePaths = []
}) {
  if (!isCoreTierEnabled()) {
    return { ok: false, reason: 'disabled' }
  }
  try {
    const core = await loadCore()
    const runtimeWasm = join(TREE_SITTER_ROOT, 'tree-sitter.wasm')
    core.configureOutlineTreeSitter?.({
      runtimeJs: join(TREE_SITTER_ROOT, 'tree-sitter.js'),
      runtimeWasm: existsSync(runtimeWasm) ? runtimeWasm : (await runtimeFilePath()) ?? runtimeWasm,
      grammarDir: join(TREE_SITTER_ROOT, 'grammars')
    })
    core.projectService.open(root)
    const rules = [...new Set([...(ignorePaths ?? []), '.deep9999-skill'].filter(Boolean))]
    core.projectService.setIgnoreFilters(rules.join(','), '')
    const outcome = await core.buildKeywordScan({
      root,
      keywords,
      scope: scope ?? '',
      regex: regex === true,
      caseSensitive: caseSensitive === true,
      expand,
      contextLines
    })
    const sanitized = sanitizeCoreContent(outcome.content ?? '', root)
    debug('core-tier', 'core scan finished', {
      hitCount: outcome.hitCount,
      fileCount: outcome.fileCount,
      tier: outcome.tier?.tier,
      tokens: outcome.tokens,
      longLineTruncated: sanitized.truncated
    })
    return {
      ok: true,
      content: sanitized.content,
      longLineTruncated: sanitized.truncated,
      hitCount: outcome.hitCount ?? 0,
      fileCount: outcome.fileCount ?? 0,
      tier: outcome.tier ?? null,
      tokens: outcome.tokens ?? 0
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    debug('core-tier', 'core scan failed, fallback', { reason })
    return { ok: false, reason }
  }
}

/** 调用 @deep9999/core 的符号范围自动展开；失败时原样返回传入范围。 */
export async function runCoreRangeExpand({ tree, ranges, scope = null, maxLines = 100 }) {
  if (!isCoreTierEnabled()) {
    return { ok: false, reason: 'disabled', ranges }
  }
  try {
    const core = await loadCore()
    return {
      ok: true,
      ranges: core.expandRangesToWholeSymbols(tree, ranges, scope, maxLines)
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    debug('core-tier', 'core range expand failed, fallback', { reason })
    return { ok: false, reason, ranges }
  }
}
