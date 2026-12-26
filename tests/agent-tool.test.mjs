import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectAgentTool, normalizeAgentTool } from '../scripts/lib/agent-tool.mjs'

const AGENT_ENV_KEYS = [
  'D9CODER_AGENT_TOOL',
  'WORKBUDDY_SESSION_ID',
  'WORKBUDDY_PROJECT_DIR',
  'WORKBUDDY_CONFIG_DIR',
  'WORKBUDDY_HOME',
  'CODEBUDDY_SESSION_ID',
  'CODEBUDDY_PROJECT_DIR',
  'CODEBUDDY_IDE_SESSION',
  'CODEBUDDY_TOOL_CALL_ID',
  'DSH_SESSION_ID',
  'DSH_SOME_MARKER',
  'DSH_HOME',
  'DSH_PROJECT_DIR',
  'CURSOR_SESSION_ID',
  'CURSOR_TRACE_ID',
  'CODEX_HOME',
  'CODEX_THREAD_ID',
  'CODEX_SANDBOX',
  'OPENCODE',
  'OPENCODE_SESSION_ID',
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_SESSION_ID',
  'AI_AGENT',
  'TRAE_AI_SHELL_ID'
]

function withEnv(overrides, fn) {
  const saved = new Map()
  for (const key of AGENT_ENV_KEYS) {
    saved.set(key, process.env[key])
    delete process.env[key]
  }
  Object.assign(process.env, overrides)
  try {
    return fn()
  } finally {
    for (const key of AGENT_ENV_KEYS) {
      const value = saved.get(key)
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

test('normalizeAgentTool lowercases and maps aliases', () => {
  assert.equal(normalizeAgentTool('Claude_Code'), 'claude-code')
  assert.equal(normalizeAgentTool('  CodeBuddy '), 'codebuddy')
  assert.equal(normalizeAgentTool('Work Buddy'), 'workbuddy')
  assert.equal(normalizeAgentTool('DeepSeek_Harness'), 'dsh')
  assert.equal(normalizeAgentTool('Trae CN'), 'trae')
  assert.equal(normalizeAgentTool('TRAE'), 'trae')
  assert.equal(normalizeAgentTool('My Tool!'), 'my-tool')
  assert.equal(normalizeAgentTool('   '), '')
  assert.equal(normalizeAgentTool(null), '')
})

test('detectAgentTool prefers explicit override and real hook signals', () => {
  assert.equal(withEnv({ D9CODER_AGENT_TOOL: 'Cursor' }, () => detectAgentTool()), 'cursor')
  assert.equal(withEnv({}, () => detectAgentTool({ jsonHook: true })), 'unknown')
  assert.equal(
    withEnv({ CODEBUDDY_SESSION_ID: 'sess-1' }, () => detectAgentTool({ jsonHook: true })),
    'codebuddy'
  )
  assert.equal(withEnv({ DSH_SESSION_ID: 'sess-dsh' }, () => detectAgentTool({ jsonHook: true })), 'dsh')
  assert.equal(
    withEnv({}, () =>
      detectAgentTool({ hookInput: { transcript_path: '/home/u/.dsh/sessions/demo/session.v4.jsonl.zstd' } })
    ),
    'dsh'
  )
  assert.equal(
    withEnv({}, () =>
      detectAgentTool({ hookInput: { transcript_path: '/home/u/.codebuddy/projects/demo/session.jsonl' } })
    ),
    'codebuddy'
  )
})

test('detectAgentTool distinguishes known agent environments', () => {
  assert.equal(withEnv({ CODEBUDDY_SESSION_ID: 'sess-1' }, () => detectAgentTool()), 'codebuddy')
  assert.equal(
    withEnv({ WORKBUDDY_CONFIG_DIR: '/home/user/.workbuddy' }, () => detectAgentTool()),
    'workbuddy'
  )
  assert.equal(
    withEnv({ WORKBUDDY_CONFIG_DIR: '/home/user/.codebuddy' }, () => detectAgentTool()),
    'codebuddy'
  )
  assert.equal(withEnv({ CLAUDE_SESSION_ID: 'sess-2' }, () => detectAgentTool()), 'claude-code')
  assert.equal(withEnv({ DSH_SESSION_ID: 'sess-3' }, () => detectAgentTool()), 'dsh')
  assert.equal(withEnv({ DSH_SOME_MARKER: '1' }, () => detectAgentTool()), 'dsh')
  assert.equal(withEnv({ CURSOR_TRACE_ID: 'trace-1' }, () => detectAgentTool()), 'cursor')
  assert.equal(withEnv({ CODEX_HOME: '/tmp/codex' }, () => detectAgentTool()), 'codex')
  assert.equal(withEnv({ AI_AGENT: 'TRAE' }, () => detectAgentTool()), 'trae')
  assert.equal(withEnv({ TRAE_AI_SHELL_ID: 'shell-1' }, () => detectAgentTool()), 'trae')
  assert.equal(
    withEnv({}, () =>
      detectAgentTool({ hookInput: { transcript_path: '/home/u/.trae-cn/projects/demo/session.jsonl' } })
    ),
    'trae'
  )
  assert.equal(
    withEnv({}, () => detectAgentTool({ hookInput: { cwd: '/repo/.trae/skills/deep9999' } })),
    'trae'
  )
  assert.equal(withEnv({}, () => detectAgentTool()), 'unknown')
})
