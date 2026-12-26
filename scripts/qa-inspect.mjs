#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  listSessions,
  loadRuns,
  parseSession,
  peekSession,
  resolveRequestedTurns,
  resolveSessions
} from './lib/qa-inspect.mjs'

const HELP = `d9coder-qa：跨会话查看当前项目的 QA、工具调用、技能运行记录与 Token 信息

用法：
  node scripts/qa-inspect.mjs [latest|倒数偏移|all] [options]
  d9coder-qa [latest|倒数偏移|all] [options]

定位会话：
  默认汇总当前项目全部会话，QA 按时间顺序跨会话统一编号；--session 可限定单个会话。
  --session <id|前缀|文件>   指定会话（不传则汇总当前项目所有会话）
  --cwd <dir>                按项目目录查找会话（默认当前目录）
  --source <auto|codebuddy|workbuddy|dsh>  会话来源（默认 auto）
  --sessions                 列出当前项目最近会话

选择 QA（当前项目跨会话，按时间从旧到新编号）：
  --qa <n|latest|all>        latest=最后 1 条；1=倒数第 2 条（上一条）；2=倒数第 3 条；0=最后 1 条；all=全部
  --question <文本>          查看跨会话包含该文本的最近一个 QA
  --list                     列出当前项目跨会话全部 QA 摘要

展示内容：
  --io, --skill-io           完整显示每条技能 CLI 调用的输入命令和输出内容（含持久化输出）
  --batches                  显示 AI 下发批次：每条 model 回复下发的 toolcall 分组，以及每批的输入/输出 token（默认显示摘要，--full 展开）
  --full                     展开完整参数、完整工具输出、全部 runs 记录、技能输入输出和完整推理
  --reasoning                显示推理片段（默认隐藏）
  --runs <path>              指定 runs.jsonl（默认 <项目>/.deep9999-skill/runs.jsonl）
  --max-text <n>             非 --full 时的文本截断长度（也可配合 --io 限长）
  --open                     在文本编辑器中打开输出内容（默认 $VISUAL/$EDITOR，否则依次尝试 code / code-insiders / cursor / xdg-open）
  --editor <cmd>             指定编辑器命令（配合 --open，可带参数，如 "code -w"）
  --json                     输出 JSON（便于脚本或 jq 处理）
  --no-color                 禁用颜色
  -h, --help                 显示帮助

示例：
  node scripts/qa-inspect.mjs --list                 # 看当前项目跨会话全部 QA 及倒数偏移
  node scripts/qa-inspect.mjs                        # 看最后 1 次 QA 的调用流程（等同 --qa latest）
  node scripts/qa-inspect.mjs --qa 1 --open          # 看倒数第 2 条 QA（上一条），并在编辑器中打开
  node scripts/qa-inspect.mjs --qa 1 --full          # 看倒数第 2 个 QA 的完整调试信息
  node scripts/qa-inspect.mjs --qa latest --io --open  # 在文本编辑器中查看最后一条 QA 的技能 IO
  node scripts/qa-inspect.mjs --qa latest --json | jq
`

function parseArgs(argv) {
  const options = { positional: [] }
  const booleanOptions = new Set([
    'help',
    'json',
    'full',
    'reasoning',
    'list',
    'sessions',
    'no-color',
    'all',
    'io',
    'skill-io',
    'batches',
    'open'
  ])
  const valueOptions = new Set([
    'session',
    'cwd',
    'source',
    'qa',
    'question',
    'runs',
    'max-text',
    'editor'
  ])
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '-h') {
      options.help = true
      continue
    }
    if (!arg.startsWith('--')) {
      options.positional.push(arg)
      continue
    }
    const eq = arg.indexOf('=')
    const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2)
    if (booleanOptions.has(key)) {
      options[key] = eq >= 0 ? arg.slice(eq + 1) !== 'false' : true
      continue
    }
    if (!valueOptions.has(key)) {
      throw new Error(`未知参数：--${key}（用 --help 查看用法）`)
    }
    if (eq >= 0) {
      options[key] = arg.slice(eq + 1)
      continue
    }
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) {
      throw new Error(`参数 --${key} 需要一个值`)
    }
    options[key] = next
    index++
  }
  if (options.all) {
    options.qa = 'all'
  }
  if (options['skill-io']) {
    options.io = true
  }
  if (options.qa === undefined && options.positional.length > 0) {
    const first = options.positional[0]
    if (/^(?:latest|last|all|\d+)$/i.test(first)) {
      options.qa = first
    }
  }
  return options
}

function makePainter(enabled) {
  const wrap = (code) => (text) => (enabled ? `\x1b[${code}m${text}\x1b[0m` : String(text))
  return {
    bold: wrap('1'),
    dim: wrap('2'),
    green: wrap('32'),
    yellow: wrap('33'),
    red: wrap('31'),
    cyan: wrap('36')
  }
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

function formatLocal(ts, { withMs = false, date = true } = {}) {
  if (!ts) {
    return '-'
  }
  const d = new Date(ts)
  const base = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  const time = withMs ? `${base}.${String(d.getMilliseconds()).padStart(3, '0')}` : base
  return date
    ? `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${time}`
    : time
}

function formatDuration(ms) {
  const value = Math.max(0, Number(ms) || 0)
  if (value < 60000) {
    return `${(value / 1000).toFixed(1)}s`
  }
  const minutes = Math.floor(value / 60000)
  const seconds = Math.floor((value % 60000) / 1000)
  if (minutes < 60) {
    return `${minutes}m${pad2(seconds)}s`
  }
  const hours = Math.floor(minutes / 60)
  return `${hours}h${pad2(minutes % 60)}m`
}

function formatOffset(ms) {
  const value = Math.max(0, Number(ms) || 0)
  if (value < 60000) {
    return `+${(value / 1000).toFixed(1)}s`
  }
  return `+${Math.floor(value / 60000)}m${pad2(Math.floor((value % 60000) / 1000))}s`
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString('en-US')
}

function truncate(text, limit) {
  const str = String(text ?? '')
  if (!Number.isFinite(limit) || str.length <= limit) {
    return str
  }
  return `${str.slice(0, limit)}…(+${str.length - limit} chars)`
}

function oneLine(text, limit) {
  return truncate(String(text ?? '').replace(/\s+/g, ' ').trim(), limit)
}

function displayLimit(options, fallback) {
  if (options['max-text'] !== undefined) {
    const value = Number(options['max-text'])
    if (!Number.isFinite(value) || value < 1) {
      throw new Error('--max-text 需要一个正整数')
    }
    return value
  }
  return options.full ? Infinity : fallback
}

function compactSkillCommands(list) {
  const counts = new Map()
  for (const item of list) {
    counts.set(item, (counts.get(item) || 0) + 1)
  }
  return [...counts.entries()]
    .map(([item, count]) => (count > 1 ? `${item}×${count}` : item))
    .join('+')
}

function toolSummary(call, limit) {
  const args = call.args || {}
  if (call.name === 'Skill') {
    return String(args.skill ?? args.name ?? '')
  }
  if (call.name === 'Bash') {
    const firstLine = String(call.command || '').split(/\r?\n/)[0]
    if (call.skillCommands.length > 0) {
      return truncate(firstLine, limit)
    }
    if (args.description) {
      return truncate(`${args.description}${firstLine ? ` · ${firstLine}` : ''}`, limit)
    }
    return truncate(firstLine || JSON.stringify(args), limit)
  }
  const target = args.file_path || args.path || args.pattern || args.skill || args.toolName
  if (target) {
    const extra = args.pattern && args.path ? ` (${args.pattern})` : ''
    return truncate(`${target}${extra}`, limit)
  }
  return truncate(JSON.stringify(args), limit)
}

function resultSummary(call, limit) {
  if (call.status === 'missing') {
    return '(无结果记录)'
  }
  if (call.name === 'Skill') {
    const text = call.resultText || ''
    return `已加载（${formatNumber(text.length)} 字符）`
  }
  const text = (call.outputFromPersisted ? call.outputText : call.resultText) || ''
  if (!text) {
    return call.status || 'ok'
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim())
  if (call.exitCode !== null && call.exitCode !== undefined && call.exitCode !== 0) {
    const errorLine =
      lines.find((line) => /未写入|错误|Error|Exception|FAILED|SyntaxError|找不到/.test(line)) ||
      lines[lines.length - 1] ||
      lines[0]
    return oneLine(errorLine || '', limit)
  }
  const first = lines.length > 0 ? lines[0] : ''
  return oneLine(first, limit)
}

function resultOk(call) {
  if (call.status === 'missing') {
    return false
  }
  if (call.resultText.includes('已拦截原生')) {
    return false
  }
  if (call.exitCode !== null && call.exitCode !== undefined && call.exitCode !== 0) {
    return false
  }
  if (call.status && !['completed', 'success', 'ok'].includes(call.status)) {
    return false
  }
  return !/^Error:|^错误[:：]/.test(call.resultText.trim())
}

function renderProjectHeader(sessions, all, selected, cwd) {
  const lines = []
  lines.push(`项目: ${sessions[0]?.cwd || cwd}`)
  lines.push(`范围: 当前项目 ${sessions.length} 个会话，共 ${all.length} 个 QA（按时间顺序跨会话编号）`)
  if (selected.length === 1) {
    const turn = selected[0]
    const offset = all.length - turn.globalIndex
    lines.push(
      `选择: 倒数第 ${offset + 1} 条（--qa ${offset === 0 ? 'latest' : offset}） · 会话 ${turn.sessionId.slice(0, 8)}${turn.sessionTitle ? ` · ${turn.sessionTitle}` : ''}`
    )
    lines.push(`文件: ${turn.sessionFile}`)
  } else if (selected.length > 1) {
    lines.push(`选择: ${selected.length} 个 QA（全局 #${selected[0].globalIndex}~#${selected[selected.length - 1].globalIndex}）`)
  }
  return lines
}

function batchToolsText(batch) {
  const names = {}
  for (const call of batch.calls) {
    names[call.name] = (names[call.name] || 0) + 1
  }
  return Object.entries(names)
    .map(([name, count]) => (count > 1 ? `${name}×${count}` : name))
    .join(' + ')
}

function renderBatches(turn, options, paint) {
  const lines = []
  const batches = turn.batches || []
  lines.push('')
  lines.push(paint.bold(`AI 下发批次（${batches.length} 批 · 同批 toolcall 由一次模型回复同时下发）:`))
  if (batches.length === 0) {
    lines.push('  （无）')
    return lines
  }
  for (const batch of batches) {
    const token = batch.token
    const tokenText = token
      ? `in ${formatNumber(token.prompt)}（命中 ${formatNumber(token.cacheHit)} / 未命中 ${formatNumber(token.cacheMiss)}） · out ${formatNumber(token.completion)}${token.reasoning ? `（思考 ${formatNumber(token.reasoning)}）` : ''} · credit ${Number(token.credit.toFixed(2))}`
      : paint.dim('无独立 token 上报（并入其它批次）')
    lines.push(
      `  #${pad2(batch.index)} step=${String(batch.stepSeq ?? '?').padEnd(3)} ${formatOffset(batch.offsetMs).padStart(6)}  ${paint.cyan(`[${batchToolsText(batch)}]`)}  ${tokenText}`
    )
    if (options.full || options.batches) {
      lines.push(paint.dim(`    messageId: ${batch.messageId || '-'}${batch.conversationRequestId ? ` · conv: ${batch.conversationRequestId}` : ''}`))
      const callNos = batch.calls
        .map((call) => {
          const no = turn.calls.findIndex((c) => c.callId && c.callId === call.callId)
          return no >= 0 ? `#${pad2(no + 1)}` : (call.name || '?')
        })
        .join(', ')
      lines.push(paint.dim(`    本批 toolcall: ${callNos || '（无）'}`))
    }
  }
  return lines
}

function renderTurn(turn, totalTurns, options, paint) {
  const lines = []
  const limitShort = displayLimit(options, 160)
  const limitResult = displayLimit(options, 120)
  const sessionTag = turn.sessionId
    ? ` · 会话 ${turn.sessionId.slice(0, 8)}（本会话第 ${turn.index}/${turn.sessionQaCount} 条）`
    : ''
  const header = `QA #${turn.globalIndex ?? turn.index}${sessionTag} · ${formatLocal(turn.startTs)} ~ ${formatLocal(turn.endTs, { date: false })}（${formatDuration(turn.durationMs)}）`
  lines.push(paint.bold(header))
  lines.push(`${paint.bold('用户问题')}:`)
  for (const line of turn.question.split(/\r?\n/)) {
    lines.push(`  ${line}`)
  }
  if (turn.attachments.images > 0 || turn.attachments.imagePaths.length > 0) {
    const paths = turn.attachments.imagePaths
    lines.push(
      `  附件: 图片 ${turn.attachments.images || paths.length} 张${paths.length ? `（${paths.join(', ')}）` : ''}`
    )
  }
  if (turn.injected.length > 0) {
    const kinds = {}
    for (const item of turn.injected) {
      kinds[item.kind] = (kinds[item.kind] || 0) + 1
    }
    const summary = Object.entries(kinds)
      .map(([kind, count]) => `${kind}×${count}`)
      .join(', ')
    lines.push(paint.dim(`系统注入: ${summary}${options.full ? ` · ${turn.injected.map((item) => item.preview).join(' | ')}` : ''}`))
  }

  const d = turn.diagnostics
  const ok = (flag) => (flag ? paint.green('✓') : paint.red('✗'))
  const skillOffsets =
    d.skillLoadOffsetMs !== null && d.skillLoadOffsetMs !== undefined
      ? `（首次 ${formatOffset(d.skillLoadOffsetMs)}）`
      : ''
  const skillPart = !d.skillLoaded
    ? `未加载 ${ok(false)}`
    : d.skillToolLoaded
      ? `已加载 ${ok(true)}${skillOffsets}`
      : `已使用 ${ok(true)}`
  const scanPart =
    d.scanCount > 0
      ? d.scanFirst
        ? `首条命令 scan ${ok(true)}（scan×${d.scanCount}）`
        : `scan×${d.scanCount} ${ok(false)}（首条为 ${d.firstSkillCommand ?? '无'}）`
      : `缺少 scan ${ok(false)}`
  const cliPart = d.runsAvailable
    ? `CLI调用 ${d.skillCliCallCount} / runs ${d.skillRunCount}`
    : `CLI调用 ${d.skillCliCallCount}（无 runs.jsonl）`
  const diagParts = [
    `skill ${skillPart}`,
    scanPart,
    cliPart,
    `失败 ${d.failedRuns}`,
    `原生编辑 ${d.nativeEditCount}`,
    `原生读搜 ${d.nativeReadSearchCount}`
  ]
  if (d.hookBlockedCount > 0) {
    diagParts.push(`hook拦截 ${d.hookBlockedCount}`)
  }
  if (d.skillLoaded && !d.skillToolLoaded) {
    diagParts.push('未调用 Skill 工具')
  }
  lines.push(`${paint.bold('诊断')}: ${diagParts.join(' | ')}`)
  const toolCounts = {}
  for (const call of turn.calls) {
    toolCounts[call.name] = (toolCounts[call.name] || 0) + 1
  }
  const toolCountText = Object.entries(toolCounts)
    .map(([name, count]) => `${name}×${count}`)
    .join(' · ')
  lines.push(`工具/技能: ${toolCountText || '（无）'}`)
  if (d.scanKeywords) {
    lines.push(`scan 关键词: ${truncate(d.scanKeywords, limitShort)}`)
  }
  if (turn.touchedFiles.length > 0) {
    lines.push(`改动文件: ${turn.touchedFiles.join(', ')}`)
  }

  const t = turn.tokens
  const tokenParts = [
    `${t.steps} 步`,
    `输入 ${formatNumber(t.prompt)}（缓存命中 ${formatNumber(t.cacheHit)} / 未命中 ${formatNumber(t.cacheMiss)}）`,
    `输出 ${formatNumber(t.completion)}${t.reasoning ? `（思考 ${formatNumber(t.reasoning)}）` : ''}`,
    `credit ${Number(t.credit.toFixed(2))}`,
    `模型耗时 ${formatDuration(t.modelDurationMs)}`
  ]
  lines.push(`${paint.bold('Token')}: ${tokenParts.join(' | ')}`)
  lines.push(...renderBatches(turn, options, paint))
  if (turn.context) {
    const cats = turn.context.usageByCategory || {}
    const catParts = Object.entries(cats)
      .filter(([key]) => key !== 'version')
      .map(([key, value]) => `${key} ${formatNumber(value)}`)
      .join(' / ')
    lines.push(
      `上下文: ${formatNumber(turn.context.contextTokens)}${catParts ? `（${catParts}）` : ''}`
    )
  }

  if (options.reasoning || options.full) {
    lines.push('')
    lines.push(paint.bold(`推理片段（${turn.reasoning.length}）:`))
    if (turn.reasoning.length === 0) {
      lines.push('  （无）')
    }
    const reasoningLimit = displayLimit(options, 400)
    for (const item of turn.reasoning) {
      const label = `[step ${item.stepSeq ?? '?'}]`
      const body = options.full && options['max-text'] === undefined
        ? item.text
        : truncate(item.text.replace(/\s+/g, ' ').trim(), reasoningLimit)
      lines.push(`  ${formatOffset(item.offsetMs)} ${label} ${body}`)
    }
  }

  lines.push('')
  lines.push(paint.bold(`工具调用流程（${turn.calls.length} 步）:`))
  if (turn.calls.length === 0) {
    lines.push('  （无）')
  }
  const showSkillIo = options.io || options.full
  turn.calls.forEach((call, callIndex) => {
    const okFlag = resultOk(call)
    const mark = okFlag ? paint.green('✓') : paint.red('✗')
    const exitTag =
      call.exitCode !== null && call.exitCode !== undefined && call.exitCode !== 0
        ? paint.red(` exit=${call.exitCode}`)
        : ''
    const skillFlag = call.skillCommands.length > 0 ? paint.cyan(`[skill:${compactSkillCommands(call.skillCommands)}]`) : ''
    const batchFlag = call.batchIndex ? paint.yellow(`[批${call.batchIndex}]`) : ''
    const summary = toolSummary(call, limitShort)
    const result = resultSummary(call, limitResult)
    lines.push(
      `  #${pad2(callIndex + 1)} ${batchFlag}${batchFlag ? ' ' : ''}${formatOffset(call.offsetMs).padStart(6)}  ${String(call.name).padEnd(12)} ${skillFlag}${skillFlag ? ' ' : ''}${summary}  ${mark}${exitTag} ${result}`
    )
    // --full 时非技能调用在此展开；技能调用的输入输出统一放到下面的技能 IO 区
    if (options.full && call.skillCommands.length === 0) {
      const argText = call.name === 'Bash' ? call.command || JSON.stringify(call.args) : JSON.stringify(call.args, null, 2)
      const limitFull = displayLimit(options, 4000)
      lines.push(paint.dim(`    args: ${truncate(argText, limitFull)}`))
      const outputText = call.outputText || call.resultText
      if (outputText) {
        lines.push(paint.dim(`    result: ${truncate(outputText, limitFull)}`))
      }
    }
  })

  if (showSkillIo) {
    const skillCalls = []
    turn.calls.forEach((call, callIndex) => {
      if (call.skillCommands.length > 0) {
        skillCalls.push({ call, callIndex })
      }
    })
    lines.push('')
    lines.push(paint.bold(`技能调用输入/输出（${skillCalls.length} 次）:`))
    if (skillCalls.length === 0) {
      lines.push('  （本 QA 未调用 D9Coder CLI）')
    }
    const ioLimit = displayLimit(options, Infinity)
    for (const { call, callIndex } of skillCalls) {
      const okFlag = resultOk(call)
      const mark = okFlag ? paint.green('✓') : paint.red('✗')
      const invocationText = (call.skillInvocations || [])
        .map(({ subcommand, run }) =>
          run
            ? `${subcommand} ${run.durationMs ?? '?'}ms exit=${run.exitCode ?? '?'} ${run.stdoutBytes ?? 0}B`
            : `${subcommand}（无 runs 记录）`
        )
        .join(' · ')
      lines.push(
        `  ${paint.bold(`#${pad2(callIndex + 1)}`)} ${formatOffset(call.offsetMs)} ${call.name} ${paint.cyan(`[skill:${call.skillCommands.join('+')}]`)} ${mark}${invocationText ? ` · ${invocationText}` : ''}`
      )
      const inputText = call.name === 'Bash'
        ? call.command || JSON.stringify(call.args)
        : JSON.stringify(call.args, null, 2)
      lines.push(`    input:`)
      for (const line of truncate(inputText, ioLimit).split(/\r?\n/)) {
        lines.push(`      ${line}`)
      }
      const outputText = call.outputText || call.resultText || ''
      const source = call.outputFromPersisted
        ? `（来自持久化文件：${call.persistedOutputPath}）`
        : call.exitCode !== null && call.exitCode !== undefined
          ? `（exit=${call.exitCode}）`
          : ''
      lines.push(`    output${source}:`)
      if (!outputText) {
        lines.push('      （空）')
      } else {
        for (const line of truncate(outputText, ioLimit).split(/\r?\n/)) {
          lines.push(`      ${line}`)
        }
      }
    }
  }

  lines.push('')
  const statsText = Object.entries(turn.commandStats)
    .map(([cmd, count]) => `${cmd}×${count}`)
    .join(' · ')
  lines.push(
    `${paint.bold('Skill CLI 统计')}: ${statsText || '（无）'}${d.runsAvailable ? `（窗口内 runs ${turn.runs.length} 条）` : '（未找到 runs.jsonl，来自工具调用）'}`
  )
  if (turn.failedRuns.length > 0) {
    lines.push(paint.red(`失败记录（${turn.failedRuns.length}）:`))
    for (const run of turn.failedRuns) {
      const argvText = Array.isArray(run.argv) ? run.argv.join(' ') : ''
      lines.push(
        `  ${formatLocal(run.timeMs, { withMs: true, date: false })}  ${String(run.command || '').padEnd(7)} ${String(run.durationMs ?? 0).padStart(4)}ms  exit=${run.exitCode ?? '?'}  ${truncate(argvText, limitShort)}`
      )
    }
  } else {
    lines.push('失败记录: 无')
  }
  if (options.full) {
    lines.push(paint.bold(`全部 Skill 运行记录（${turn.runs.length}）:`))
    const limitFull = displayLimit(options, 4000)
    for (const run of turn.runs) {
      const argvText = Array.isArray(run.argv) ? run.argv.join(' ') : ''
      lines.push(
        `  ${formatLocal(run.timeMs, { withMs: true, date: false })}  ${String(run.command || '').padEnd(7)} ${String(run.durationMs ?? 0).padStart(4)}ms  exit=${run.exitCode ?? '?'}  ${run.stdoutBytes ?? 0}B  ${truncate(argvText, limitFull)}`
      )
    }
  }

  if (turn.assistant.length > 0) {
    lines.push('')
    lines.push(paint.bold(`助手输出（${turn.assistant.length}）:`))
    const assistantLimit = displayLimit(options, 1600)
    turn.assistant.forEach((item, index) => {
      const isFinal = index === turn.assistant.length - 1
      const label = turn.assistant.length === 1 ? '回答' : isFinal ? '最终' : `中间${index + 1}`
      lines.push(`  [${label}] ${formatLocal(item.ts, { date: false })}`)
      for (const line of truncate(item.text, assistantLimit).split(/\r?\n/)) {
        lines.push(`    ${line}`)
      }
    })
  }
  return lines
}

function renderList(sessions, all, paint, cwd) {
  const lines = [
    paint.bold(`项目: ${sessions[0]?.cwd || cwd}`),
    `范围: 当前项目 ${sessions.length} 个会话，共 ${all.length} 个 QA（# 为全局顺序，倒N 对应 --qa N，倒0 即 latest）`,
    ''
  ]
  for (const turn of all) {
    const d = turn.diagnostics
    const flags = [
      `skill=${d.skillLoaded ? 'Y' : 'N'}`,
      ...(d.skillLoaded && !d.skillToolLoaded ? ['未调用 Skill 工具'] : []),
      `scan=${d.scanCount > 0 ? (d.scanFirst ? '首' : '非首') : '无'}`,
      `tok=${formatNumber(turn.tokens.total)}`,
      `credit=${Number(turn.tokens.credit.toFixed(2))}`
    ]
    if (d.failedRuns > 0) {
      flags.push(`失败=${d.failedRuns}`)
    }
    if (d.nativeEditCount > 0) {
      flags.push(`原生编辑=${d.nativeEditCount}`)
    }
    lines.push(
      `#${String(turn.globalIndex).padEnd(3)} 倒${String(all.length - turn.globalIndex).padEnd(2)} ${String(turn.sessionId || '').slice(0, 8)} #${String(turn.index).padEnd(2)} ${formatLocal(turn.startTs)}  ${formatDuration(turn.durationMs).padStart(6)}  ${flags.join(' ')}  ${oneLine(turn.question, 80)}`
    )
  }
  if (all.length > 1) {
    lines.push('')
    lines.push(paint.dim(`查看详情：d9coder-qa --qa latest（最后一条）或 --qa 1（倒数第 2 条）[--full]`))
  }
  return lines
}

function renderJson(sessions, all, selected, cwd) {
  const primary = sessions.find((item) => item.id === selected[0]?.sessionId) || sessions[0]
  return JSON.stringify(
    {
      project: primary.cwd || cwd,
      sessionCount: sessions.length,
      qaCount: all.length,
      session: {
        id: primary.id,
        file: primary.file,
        cwd: primary.cwd,
        title: primary.title,
        models: primary.models,
        source: primary.source,
        recordCount: primary.recordCount,
        qaCount: primary.turns.length
      },
      qa: selected
    },
    null,
    2
  )
}

function openInEditor(text, options, label) {
  const dir = join(tmpdir(), 'd9coder-qa')
  mkdirSync(dir, { recursive: true })
  const safeLabel = String(label || 'output').replace(/[^\w.-]+/g, '-').slice(0, 60)
  const file = join(dir, `${safeLabel}.txt`)
  writeFileSync(file, text, 'utf8')
  const candidates = []
  if (options.editor) {
    candidates.push(String(options.editor))
  } else {
    for (const key of ['VISUAL', 'EDITOR']) {
      if (process.env[key]) {
        candidates.push(process.env[key])
      }
    }
    candidates.push('code', 'code-insiders', 'cursor', 'xdg-open')
  }
  const quoted = `'${file.replace(/'/g, `'\\''`)}'`
  for (const editor of candidates) {
    const first = String(editor).trim().split(/\s+/)[0] || ''
    const probe = spawnSync('sh', ['-c', `command -v ${first}`], { stdio: 'ignore' })
    if (probe.status !== 0) {
      continue
    }
    const result = spawnSync(`${editor} ${quoted}`, { shell: true, stdio: 'inherit' })
    if (!result.error && result.status !== 127) {
      process.stdout.write(`已在编辑器中打开：${file}（${editor}）\n`)
      return
    }
  }
  if (options.editor) {
    throw new Error(`编辑器启动失败：${options.editor}（内容已保存到 ${file}）`)
  }
  process.stdout.write(`未找到可用编辑器，内容已保存到：${file}\n`)
}

function emitOutput(text, options, label) {
  if (!options.open) {
    process.stdout.write(text)
    return
  }
  openInEditor(text, options, label)
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write(`${HELP}\n`)
    return 0
  }
  const colorEnabled =
    Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && !options['no-color'] && !options.json && !options.open
  const paint = makePainter(colorEnabled)
  const cwd = options.cwd || process.cwd()

  if (options.sessions) {
    const items = listSessions({ cwd, source: options.source || 'auto' })
    if (items.length === 0) {
      process.stdout.write(`没有找到会话：${cwd}\n`)
      return 0
    }
    const lines = [`${paint.bold('最近会话')}（${cwd}）:`]
    for (const item of items) {
      const brief = peekSession(item.file)
      const title = brief.title ? ` · ${brief.title}` : ''
      lines.push(
        `  ${formatLocal(item.mtimeMs)}  ${item.id}  ${String(brief.qaCount).padStart(2)} QA  ${brief.model || '-'}  ${item.file}${title}`
      )
    }
    emitOutput(`${lines.join('\n')}\n`, options, 'sessions')
    return 0
  }

  const sessions = resolveSessions({
    session: options.session,
    cwd,
    source: options.source || 'auto'
  })
  if (sessions.length === 0) {
    process.stderr.write(`未找到该项目的会话记录：${cwd}（可用 --session <id|文件> 指定）\n`)
    return 1
  }
  const runs = loadRuns(sessions[0].cwd || cwd, options.runs)
  const { all, selected } = resolveRequestedTurns(sessions, runs, options)
  const fileLabel = `${String(selected[0]?.sessionId || sessions[0].id).slice(0, 8)}-qa${selected.map((turn) => turn.globalIndex).join('-') || 'none'}`

  if (options.list) {
    emitOutput(`${renderList(sessions, all, paint, cwd).join('\n')}\n`, options, `${sessions.length}-sessions-list`)
    return 0
  }
  if (all.length === 0) {
    process.stderr.write(`会话中没有找到真实用户提问：${sessions[0].file}\n`)
    return 1
  }
  if (options.json) {
    emitOutput(`${renderJson(sessions, all, selected, cwd)}\n`, options, fileLabel)
    return 0
  }
  const lines = renderProjectHeader(sessions, all, selected, cwd)
  if (all.length > 1 && selected.length === 1) {
    lines.push(paint.dim(`提示：当前项目共 ${all.length} 个 QA，可用 --list 查看全部，--qa latest 看最后一条，--qa 1 看倒数第 2 条`))
  }
  for (const turn of selected) {
    lines.push('')
    lines.push(...renderTurn(turn, all.length, options, paint))
  }
  if (all.length > 1 && selected.length === all.length) {
    lines.push('')
    lines.push(paint.dim(`共 ${all.length} 个 QA`))
  }
  emitOutput(`${lines.join('\n')}\n`, options, fileLabel)
  return 0
}

try {
  process.exitCode = main()
} catch (error) {
  process.stderr.write(`错误：${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
