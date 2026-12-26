import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { loadSkillConfig } from './config.mjs'
import { debug } from './debug.mjs'

export function resolveAuxConfig(root) {
  const config = loadSkillConfig(root)
  const aux = config?.auxAi ?? {}
  const baseUrl =
    process.env.DEEP9999_SKILL_AUX_BASE_URL ||
    (typeof aux.baseUrl === 'string' ? aux.baseUrl : '') ||
    (typeof aux.endpoint === 'string' ? aux.endpoint : '')
  const model =
    process.env.DEEP9999_SKILL_AUX_MODEL ||
    (typeof aux.model === 'string' ? aux.model : '')
  let apiKey = process.env.DEEP9999_SKILL_AUX_API_KEY || (typeof aux.apiKey === 'string' ? aux.apiKey : '')
  if (!apiKey && typeof aux.apiKeyEnv === 'string' && aux.apiKeyEnv) {
    apiKey = process.env[aux.apiKeyEnv] || ''
  }
  if (!baseUrl || !model) {
    return null
  }
  let endpoint = baseUrl.replace(/\/+$/, '')
  if (!endpoint.endsWith('/chat/completions')) {
    endpoint = endpoint.endsWith('/v1')
      ? `${endpoint}/chat/completions`
      : `${endpoint}/v1/chat/completions`
  }
  return { endpoint, model, apiKey: apiKey || '' }
}

export function collectProjectOverview(root, matcher) {
  const top = []
  try {
    const entries = readdirSync(root, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const entry of entries) {
      if (top.length >= 60) {
        break
      }
      if (entry.name === '.deep9999-skill') {
        continue
      }
      if (entry.isDirectory() && matcher?.isExcluded(entry.name, true)) {
        continue
      }
      if (entry.isSymbolicLink()) {
        continue
      }
      top.push(entry.isDirectory() ? `${entry.name}/` : entry.name)
    }
  } catch {
    // 忽略读取失败
  }
  let packageInfo = null
  const packageFile = join(root, 'package.json')
  if (existsSync(packageFile)) {
    try {
      const pkg = JSON.parse(readFileSync(packageFile, 'utf8'))
      packageInfo = {
        name: pkg.name,
        description: pkg.description,
        scripts: pkg.scripts ? Object.keys(pkg.scripts).slice(0, 12) : undefined
      }
    } catch {
      packageInfo = null
    }
  }
  let readmeHead = ''
  for (const name of ['README.md', 'README.txt', 'readme.md']) {
    const file = join(root, name)
    if (existsSync(file)) {
      try {
        readmeHead = readFileSync(file, 'utf8').split(/\r?\n/).slice(0, 20).join('\n').slice(0, 1200)
      } catch {
        readmeHead = ''
      }
      break
    }
  }
  return {
    rootName: root.split(/[\\/]/).pop(),
    topLevel: top,
    packageInfo,
    readmeHead
  }
}

function parseJsonFromContent(content) {
  const cleaned = String(content ?? '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  try {
    return JSON.parse(cleaned)
  } catch {
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1))
    }
    throw new Error('辅助 AI 返回的不是合法 JSON')
  }
}

export function validateAuxDecision(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('辅助 AI 返回必须是 JSON 对象')
  }
  const needScan = value.needScan
  if (typeof needScan !== 'boolean') {
    throw new Error('辅助 AI 返回缺少布尔字段 needScan')
  }
  if (!Array.isArray(value.keywords)) {
    throw new Error('辅助 AI 返回缺少字符串数组字段 keywords')
  }
  const keywords = []
  for (const item of value.keywords) {
    if (typeof item !== 'string') {
      throw new Error('辅助 AI 返回的 keywords 只能包含字符串')
    }
    const trimmed = item.trim()
    if (trimmed && !keywords.includes(trimmed)) {
      keywords.push(trimmed)
    }
  }
  if (needScan && keywords.length === 0) {
    throw new Error('辅助 AI 判断需要扫描，但 keywords 为空')
  }

  return { needScan, keywords }
}

export async function requestAuxScanDecision(root, options = {}) {
  const config = resolveAuxConfig(root)
  if (!config) {
    throw new Error(
      '未配置辅助 AI：请先按用户请求一次性提取 1~10 个关键词（标识符、文件名、报错文本、UI 文案等，含同义词），改用 scan --keywords "关键词1,关键词2" 重试。只有需要外部模型代为提取关键词时，才在 .deep9999-skill/config.json 配置 auxAi.baseUrl / auxAi.model / API Key（或 apiKeyEnv）。'
    )
  }
  const overview = options.overview ?? collectProjectOverview(root, options.matcher)
  const userText = [
    options.query ? `用户需求：${options.query}` : '用户需求：修改当前项目代码',
    `项目概览：${JSON.stringify(overview)}`
  ].join('\n')
  const systemText = [
    '你是代码定位预处理助手。根据项目概览判断是否需要本地关键字扫描，并一次性给出 1~10 个用于本地检索的业务关键词（含中英文同义词），不要只给一个词等待后续试探。',
    '只输出 JSON，格式固定为：{"needScan": true, "keywords": ["关键词1", "关键词2"]}',
    '不要输出角色、技能、解释或其他字段。关键词尽量短且适合本地字符串/正则检索。'
  ].join('\n')
  const body = {
    model: config.model,
    temperature: 0,
    max_tokens: 300,
    messages: [
      { role: 'system', content: systemText },
      { role: 'user', content: userText }
    ]
  }
  const headers = { 'content-type': 'application/json' }
  if (config.apiKey) {
    headers.authorization = `Bearer ${config.apiKey}`
  }
  debug('aux-ai', 'request prepared', {
    endpoint: config.endpoint,
    model: config.model,
    systemChars: systemText.length,
    userChars: userText.length,
    hasApiKey: Boolean(config.apiKey)
  })
  let response
  try {
    response = await fetch(config.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000)
    })
  } catch (error) {
    throw new Error(`辅助 AI 请求失败：${error.message}`)
  }
  const responseText = await response.text()
  debug('aux-ai', 'response received', {
    status: response.status,
    chars: responseText.length
  })
  if (!response.ok) {
    throw new Error(`辅助 AI 返回 HTTP ${response.status}：${responseText.slice(0, 400)}`)
  }
  let parsed
  try {
    parsed = JSON.parse(responseText)
  } catch (error) {
    throw new Error(`辅助 AI 响应不是 JSON：${error.message}`)
  }
  const content =
    parsed?.choices?.[0]?.message?.content ??
    parsed?.choices?.[0]?.text ??
    parsed?.output_text ??
    ''
  if (!content) {
    throw new Error('辅助 AI 响应中没有文本内容')
  }
  let decision
  try {
    decision = parseJsonFromContent(content)
  } catch (error) {
    throw new Error(`辅助 AI 输出格式不合法：${error.message}`)
  }
  const validated = validateAuxDecision(decision)
  debug('aux-ai', 'decision validated', validated)
  return validated
}
