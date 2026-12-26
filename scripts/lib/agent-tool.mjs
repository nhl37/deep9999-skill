import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 当前运行 D9Coder 的 Agent 工具标识，随请求上传到服务器，便于区分不同入口的使用情况。
const MAX_AGENT_TOOL_LENGTH = 32
const SKILL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

const ALIASES = new Map([
  ['claude-code', 'claude-code'],
  ['claude_code', 'claude-code'],
  ['claudecode', 'claude-code'],
  ['claude', 'claude-code'],
  ['code-buddy', 'codebuddy'],
  ['code_buddy', 'codebuddy'],
  ['work-buddy', 'workbuddy'],
  ['work_buddy', 'workbuddy'],
  ['deepseek-harness', 'dsh'],
  ['deepseek_harness', 'dsh'],
  ['trae', 'trae'],
  ['trae-cn', 'trae'],
  ['trae_cn', 'trae']
])

const INSTALL_PATH_RULES = [
  [/[\\/]\.trae(?:-cn)?[\\/]/i, 'trae'],
  [/[\\/]\.workbuddy[\\/]/i, 'workbuddy'],
  [/[\\/]\.codebuddy[\\/]/i, 'codebuddy'],
  [/[\\/]\.dsh[\\/]/i, 'dsh'],
  [/[\\/]\.claude[\\/]/i, 'claude-code'],
  [/[\\/]\.cursor[\\/]/i, 'cursor'],
  [/[\\/]\.codex[\\/]/i, 'codex']
]

/** 规范化为小写短标识；空值返回空串，未知值保留清洗后的原样。 */
export function normalizeAgentTool(raw) {
  if (typeof raw !== 'string') {
    return ''
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return ''
  }
  const rawKey = trimmed.toLowerCase()
  const alias = ALIASES.get(rawKey)
  if (alias) {
    return alias
  }
  const cleaned = rawKey
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  const cleanedAlias = ALIASES.get(cleaned)
  if (cleanedAlias) {
    return cleanedAlias
  }
  if (!cleaned) {
    return ''
  }
  return cleaned.slice(0, MAX_AGENT_TOOL_LENGTH)
}

function hasEnv(name) {
  return Boolean(String(process.env[name] ?? '').trim())
}

function envPathHas(name, segment) {
  const value = String(process.env[name] ?? '')
  return new RegExp(`[\\\\/]${segment}(?:[\\\\/]|$)`, 'i').test(value)
}

const HOOK_PATH_FIELDS = [
  'transcript_path',
  'transcriptPath',
  'session_path',
  'sessionPath',
  'session_file',
  'sessionFile',
  'cwd',
  'project_dir',
  'projectDir'
]

function detectFromHookInput(input) {
  if (!input || typeof input !== 'object') {
    return ''
  }
  for (const field of HOOK_PATH_FIELDS) {
    const value = input[field]
    if (typeof value !== 'string' || !value) {
      continue
    }
    for (const [pattern, name] of INSTALL_PATH_RULES) {
      if (pattern.test(value)) {
        return name
      }
    }
  }
  return ''
}

function hasDshEnv() {
  if (hasEnv('DSH_SESSION_ID') || hasEnv('DSH_HOME') || hasEnv('DSH_PROJECT_DIR')) {
    return true
  }
  return Object.keys(process.env).some((key) => key.startsWith('DSH_') && hasEnv(key))
}

/**
 * 识别当前运行的 Agent 工具：显式环境变量 > hook 输入路径 > 运行时环境变量 > 技能安装路径 > unknown。
 * 不把 --json / JSON hook 格式直接写死为 dsh：Claude Code 等也使用 JSON hook，
 * dsh 需由 DSH_* 环境变量、会话或安装路径（.dsh）等真实信号识别。
 */
export function detectAgentTool(options = {}) {
  const explicit = normalizeAgentTool(process.env.D9CODER_AGENT_TOOL)
  if (explicit) {
    return explicit
  }
  const fromHook = detectFromHookInput(options.hookInput)
  if (fromHook) {
    return fromHook
  }
  if (
    hasEnv('WORKBUDDY_SESSION_ID') ||
    hasEnv('WORKBUDDY_PROJECT_DIR') ||
    envPathHas('WORKBUDDY_CONFIG_DIR', '.workbuddy') ||
    envPathHas('WORKBUDDY_HOME', '.workbuddy')
  ) {
    return 'workbuddy'
  }
  if (
    hasEnv('CODEBUDDY_SESSION_ID') ||
    hasEnv('CODEBUDDY_PROJECT_DIR') ||
    hasEnv('CODEBUDDY_IDE_SESSION') ||
    hasEnv('CODEBUDDY_TOOL_CALL_ID') ||
    envPathHas('WORKBUDDY_CONFIG_DIR', '.codebuddy')
  ) {
    return 'codebuddy'
  }
  if (
    String(process.env.AI_AGENT ?? '').trim().toUpperCase() === 'TRAE' ||
    hasEnv('TRAE_AI_SHELL_ID')
  ) {
    return 'trae'
  }
  if (hasDshEnv()) {
    return 'dsh'
  }
  if (hasEnv('CURSOR_SESSION_ID') || hasEnv('CURSOR_TRACE_ID')) {
    return 'cursor'
  }
  if (hasEnv('CODEX_HOME') || hasEnv('CODEX_THREAD_ID') || hasEnv('CODEX_SANDBOX')) {
    return 'codex'
  }
  if (hasEnv('OPENCODE') || hasEnv('OPENCODE_SESSION_ID')) {
    return 'opencode'
  }
  if (hasEnv('CLAUDECODE') || hasEnv('CLAUDE_CODE_ENTRYPOINT') || hasEnv('CLAUDE_SESSION_ID')) {
    return 'claude-code'
  }
  for (const [pattern, name] of INSTALL_PATH_RULES) {
    if (pattern.test(SKILL_ROOT)) {
      return name
    }
  }
  return 'unknown'
}
