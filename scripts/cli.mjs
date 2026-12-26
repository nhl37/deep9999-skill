#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { optBool, optString, parseCli } from './lib/args.mjs'
import { setDebug, debug } from './lib/debug.mjs'

import { runEvidence } from './lib/evidence.mjs'
import { describeFilters, filtersPath, loadOrCreateFilters } from './lib/filters.mjs'
import { resolveWorkspace } from './lib/fs-utils.mjs'
import { developerSiteUrl, loginDeveloper, logoutDeveloper, readDeveloperAccount } from './lib/developer-account.mjs'
import { authorizeQa, authorizationChoicePrompt, betaCodePath, checkLicense, ensureTurn, getMachineId } from './lib/license-crypto.mjs'
import { runOpsProbeCommand } from './lib/ops-probe.mjs'
import { runPay } from './lib/pay.mjs'
import { runPatch } from './lib/patch.mjs'
import { runReadLongLine, runReadMulti, runReadPlan } from './lib/read.mjs'
import { beginRunLog } from './lib/run-log.mjs'
import { runScan } from './lib/scan.mjs'
import { runSearch } from './lib/search.mjs'
import { runStructure } from './lib/structure.mjs'

const HELP = `D9Coder：受控扫描、读取与补丁写入

用法：
  node scripts/cli.mjs <command> [options]

命令：
  scan       本地关键词扫描生成报告（按需调用；--query 需配置辅助 AI）
  search     本地关键词/正则检索（不进入读取台账）
  structure  查看过滤后的项目文件树（别名 get_project_structure）
  evidence   取证：运行版本/构建产物/重复定义/文件 hash
  read       受控读取：优先 --symbol "<symbol>" / "symbol[起,止]"（$file$ 仅兜底）；辅助 --outline / --skeleton / --whole
  read_long_line  完整读取指定起止行的原始内容（不截断超大行）
  patch      按 old_start/old_end 锚点（可选 middle_regex）写入修改（顶层 --symbol 或 --range 互斥）；授权在 CLI 入口统一校验
  ops_probe  只读诊断工具：系统/进程/端口/网络/日志/文件/应用目录/等待（不执行安装或修改）
  pay        一次性买断授权：pay request 发起 10 元支付、pay query 查询支付状态
  login      注册用户登录：login --username <用户名> --token <15分钟临时token>，校验通过后本机永久免费
  logout     清除本机开发者登录凭证
  account    查看本机开发者登录状态
  license    查看本机买断或开发者登录授权状态
  filters    查看或刷新过滤目录配置（.deep9999-skill/filters.json）
  version    显示版本
  help       显示帮助

全局参数：
  --root <dir>    工作区根目录（默认当前目录或 DEEP9999_SKILL_ROOT）
  --file <path>   --path 的别名（等价于 --path）
  --debug         输出调试日志到 stderr（开发区默认开，发布包默认关；--debug / DEEP9999_SKILL_DEBUG=1|0 覆盖）
  --no-run-log    本次不写运行记录（开发区默认写，发布包不写；DEEP9999_SKILL_RUN_LOG=0 关闭）
  DEEP9999_SKILL_READ_LEDGER=1  开启读取台账（默认关闭：不读旧台账去重，也不写 read-ledger.json；也接受 true/on/yes）
  -h, --help      显示帮助

scan：
  --keywords <a,b|JSON>      主 AI 自行提取的关键词（默认方式，无需辅助 AI）
  --query <text>             交给已配置的辅助 AI 提取关键词（可选）
  --path <dir|file>          限定扫描路径
  --context-lines <0-3>      命中扩展行数（默认 1）
  --max-hits <n>             最大命中数（默认 400）
  --max-lines <n> --max-tokens <n> --max-chars <n>
  --regex --case-sensitive --include-ignored --verbose（显示忽略目录等附加信息）
  --refresh-filters --no-filters-write
  （默认调用 @deep9999/core buildKeywordScan 做分级压缩；--max-hits/--include-ignored/--context-lines 仅回退内置渲染时生效；
   core 固定每词 200 命中/40 文件/300 行/12k token/60k 字符，技能默认再截到 200 行 / 6000 token（中文≈1字/token、英文≈4字符/token 估算），--max-chars 显式传入才生效；DEEP9999_SKILL_CORE=0 回退内置渲染）

structure（别名 get_project_structure）：
  --path <dir|file>   只返回该子树（省略为项目根）
  --depth <n>         展开层级，默认 2；0 表示不限
  --offset <n>        起始行（0 基，默认 0）
  --limit <n>         返回行数（默认 400，最多 1000）
  --refresh-filters --no-filters-write

evidence：
  --scope runtime,artifacts,duplicates,files   默认 runtime,artifacts
  --symbol <name>          检查某个符号的所有定义位置
  --paths a,b              计算 hash/mtime/size 的相对路径（最多 12）
  --contains a,b           检查关键字是否在产物或 build-meta.strings（最多 10）
  --runtime-file <path>    runtime-evidence.json 路径（或 DEEP9999_RUNTIME_EVIDENCE）

search：
  --keywords <a,b|JSON>  关键词
  --path <dir|file>      限定路径
  --max-hits <n>         最大命中（默认 400，最多 2000）
  --expand auto|hit|context
  --context-lines <0-3>
  --regex --case-sensitive --include-ignored --max-chars <n>
  --refresh-filters --no-filters-write
  （默认调用 @deep9999/core 做分级压缩，输出用 L 行号定位；--max-hits/--include-ignored 仅回退时生效；
    --expand/--context-lines/--max-chars 透传或后置截断；DEEP9999_SKILL_CORE=0 回退内置渲染）

read：
  --path/--file <file>          可传多个（逗号分隔、JSON 数组或重复传；也可用 --paths）；--outline/--skeleton 时一次返回多个文件的骨架树
  --symbol "<path|name>[,...]"   优先指定要读的符号（逗号分隔可一次读多个）；已知行号或符号过大用 "symbol[绝对起,绝对止]"；$file$ / '*' 仅作无符号可指时的兜底（须用单引号，避免 shell 展开）
                                 支持单符号附加绝对行切片（交集）："login,logout[1-40],Class › method[80-120]"（兼容 [1,40]）
  --plan '<json>'|<file.json>    批量读取：JSON 数组或文件，每项 {path,symbol|symbols|outline|skeleton|whole,fresh,maxLines...}，一次返回多个文件/符号
  --outline | --skeleton | --whole    # --outline/--skeleton 可与 --symbol 同用：焦点树（指定符号/范围展开正文，其余节点折叠）
  --line <n[,n...]>         行模式：读取这些行各自所在最小符号，输出「文件名 符号[范围]」+正文；--expand 扩展行与该符号范围取交集（默认 0）；也支持 --line 4 --line 11 或 --line "[4,11]"；连续区间用 --line 30-55（也支持 30..55 / 30~55，可与逗号混用，末尾超出文件时截到末行）
  --chain [true|false]      输出调用方链：--line / --symbol 默认 true，传 false 关闭；其他模式忽略不报错（确认影响面时保留，只核对正文时传 false 省去全项目检索）
  --fresh                  忽略台账去重
  --max-lines <n> --max-tokens <n> --max-chars <n>   # 显式传入才启用预算；默认不限制
  （正文中超长行只显示前 50 字符 + 后 50 字符；需完整内容用 read_long_line）
read_long_line：
  --path <file>
  --start <前50字符原文> --end <后50字符原文>   # 必填，填截断行的前/后 50 字符；按 start+省略内容+end 匹配并完整输出原始行
patch：
  --path <file>
  --symbol "<path>" | --range "range[12,100]"   二选一（--range 直接复制 read 首行的 range[12,100]）；
  --edits-file <file> | --edits '<json>' | stdin   accepts {"edits":[...]} or [...]
  old_start 只写开头、old_end 只写结尾（old_end 不能是 old_start 的子串/后缀）
  --dry-run                仅预览不写入
  --force                  忽略台账 hash 变化检查
  （授权/收费判断在 QA 提问由 hook 完成，并在 CLI 入口兜底校验；pay/license/help/version/filters 免校验）
filters：
  node scripts/cli.mjs filters [--json] [--refresh-filters] [--no-filters-write]

内测码（免命令：把内测码写入固定文件后重新提问 / 执行 pay request，客户端自动联网激活，每码最多 3 台机器）：
  Linux:   /home/<用户>/.d9coder/beta-code
  macOS:   /Users/<用户>/.d9coder/beta-code
  Windows: C:\\Users\\<用户>\\.d9coder\\beta-code

ops_probe（只读诊断，排查环境问题时优先调用，不要用 ps/ss/ls/cat/curl 等 shell 命令替代）：
  --action <system|process|port|http|log|file|app|wait>
  --args '<json>'           直接传完整参数对象（与下方参数混用时命令行参数优先）
  process: --pattern <a|b> --limit <n>
  port:    --port <1-65535>
  http:    --url <u> | --urls <u1,u2> --timeoutSec <n> --includeBody [true|false] --maxBytes <n> --bodyPattern <regex>
  log:     --path <file> --lines <n> --pattern <substr>
  file:    --path <p> | --paths <a,b> --mode <read|search|list|find> --pattern <regex>
           --lines <n> --startLine <n> --endLine <n> --sort <name|mtime|size>
           --include <glob> --depth <n> --contextLines <n> --caseSensitive [true|false]
           --limit <n>（list/find/search，默认 50；list 最大 300、find/search 最大 200）
  通用：--maxChars <n>   限制单次返回总字符数（200-12000，默认 12000）
  wait:    --pid <pid> | --path <file> --untilBytes <n> --waitSec <n> --logPath <file>
  --urls / --paths 可重复传多个，也可用逗号或 JSON 数组；路径支持 ~、相对 --root、* / ? / ** 通配。


`

function readVersion() {
  try {
    const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    return JSON.parse(raw).version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

function printFilters(root, options) {
  const refresh = optBool(options, 'refreshFilters', false)
  const write = options.noFiltersWrite !== true
  const config = loadOrCreateFilters(root, { refresh, write, debug })
  if (optBool(options, 'json', false)) {
    return JSON.stringify(config, null, 2)
  }
  const lines = [
    `配置文件：${filtersPath(root)}${write ? '' : '（本次未写入）'}`,
    `includes：${config.includes.length ? config.includes.join(', ') : '（无）'}`,
    `extraExcludes：${config.extraExcludes.length ? config.extraExcludes.join(', ') : '（无）'}`,
    `excludes（${config.excludes.length} 项）：`
  ]
  for (const item of config.excludes) {
    lines.push(`- ${item.path}  [${item.source}] ${item.reason}`)
  }
  return lines.join('\n')
}

const LICENSED_COMMANDS = new Set([
  'scan', 'search', 'structure', 'get_project_structure', 'get-project-structure',
  'evidence', 'read', 'read_long_line', 'read-long-line', 'readLongLine',
  'patch', 'ops_probe', 'ops-probe', 'opsProbe'
])

async function runCommand(root, command, positional, options) {
  if (LICENSED_COMMANDS.has(command)) {
    ensureTurn()
    const auth = await authorizeQa()
    if (!auth.allowed) {
      process.stdout.write(`${authorizationChoicePrompt(fileURLToPath(import.meta.url), auth.message)}\n`)
      return 1
    }
  }
  if (command === 'scan') {
    const report = await runScan(root, options)
    process.stdout.write(`${report}\n`)
    return 0
  }
  if (command === 'search') {
    const result = await runSearch(root, options)
    process.stdout.write(`${result}\n`)
    return 0
  }
  if (command === 'structure' || command === 'get_project_structure' || command === 'get-project-structure') {
    process.stdout.write(`${runStructure(root, options)}\n`)
    return 0
  }
  if (command === 'evidence') {
    const result = await runEvidence(root, options)
    process.stdout.write(`${result}\n`)
    return 0
  }
  if (command === 'read') {
    if (options.plan !== undefined) {
      const result = await runReadPlan(root, options)
      process.stdout.write(`${result.output}\n`)
      return result.exitCode
    }
    const result = await runReadMulti(root, options)
    process.stdout.write(`${result.output}\n`)
    return result.exitCode
  }
  if (command === 'read_long_line' || command === 'read-long-line' || command === 'readLongLine') {
    const result = await runReadLongLine(root, options)
    process.stdout.write(`${result}\n`)
    return 0
  }
  if (command === 'patch') {
    const result = await runPatch(root, options)
    process.stdout.write(`${result.output}\n`)
    return result.exitCode
  }
  if (command === 'ops_probe' || command === 'ops-probe' || command === 'opsProbe') {
    const result = await runOpsProbeCommand(root, options, positional)
    process.stdout.write(`${result.output}\n`)
    return result.exitCode
  }
  if (command === 'filters') {
    if (positional[0] === 'refresh') {
      options.refreshFilters = true
    }
    process.stdout.write(`${printFilters(root, options)}\n`)
    return 0
  }
  if (command === 'pay') {
    const result = await runPay(root, positional, options)
    if (result.stdout) process.stdout.write(`${result.stdout.endsWith('\n') ? '' : '\n'}${result.stdout}`)
    if (result.stderr) process.stderr.write(`${result.stderr.endsWith('\n') ? '' : '\n'}${result.stderr}`)
    return result.exitCode
  }
  if (command === 'login') {
    const result = await loginDeveloper({
      token: options.token || options.tempToken,
      username: options.username || options.phone
    })
    if (!result.ok) {
      process.stdout.write(`${result.message}\n`)
      return 1
    }
    process.stdout.write(`已登录开发者账号（永久免费，跳过买断审核）\n用户号：${result.user.userId ?? '-'}\n账号：${result.user.username ?? '-'}\n`)
    return 0
  }
  if (command === 'logout') {
    logoutDeveloper()
    process.stdout.write('已清除本机开发者登录凭证\n')
    return 0
  }
  if (command === 'account') {
    const account = readDeveloperAccount()
    if (!account) {
      process.stdout.write(`未登录开发者账号\n注册/登录地址：${developerSiteUrl()}\n`)
      return 0
    }
    process.stdout.write(`已登录开发者账号（永久免费，本地签名凭证）\n用户号：${account.userId ?? '-'}\n账号：${account.username ?? '-'}\n凭证签发时间：${account.verifiedAt || '-'}\n`)
    return 0
  }
  if (command === 'license') {
    const result = await checkLicense()
    if (result.developerFree) {
      process.stdout.write(`本机已登录开发者账号（离线验签通过，永久免费，跳过买断审核）\n用户号：${result.developerUser?.userId ?? '-'}\n账号：${result.developerUser?.username ?? '-'}\n机器码：${getMachineId()}\n`)
    } else if (result.licensed) {
      process.stdout.write(`本机已买断（永久授权有效）\n机器码：${getMachineId()}\n内测码文件：${betaCodePath()}\n`)
    } else {
      const remainingRaw = result.freeRemaining ?? result.remaining
      const remaining = Number.isFinite(remainingRaw) ? remainingRaw : 0
      const quotaText = remaining > 0 ? `剩余免费次数：${remaining}` : '免费次数已用完，需要付费'
      process.stdout.write(`本机未买断（无有效授权）\n${quotaText}\n机器码：${getMachineId()}\n内测码文件：${betaCodePath()}\n`)
    }
    return 0
  }
  throw new Error(`未知命令：${command}（使用 help 查看用法）`)
}

const RELEASE_MARKER = new URL('./.release', import.meta.url)

function envFlag(name) {
  const raw = String(process.env[name] ?? '').trim().toLowerCase()
  if (!raw) return undefined
  if (['1', 'true', 'on', 'yes'].includes(raw)) return true
  if (['0', 'false', 'off', 'no'].includes(raw)) return false
  return undefined
}

async function main() {
  const { command, positional, options } = parseCli(process.argv.slice(2))
  // debug 默认关闭，避免 stderr 调试日志混入工具输出；仅 --debug 或 DEEP9999_SKILL_DEBUG=1 时输出
  const isRelease = existsSync(RELEASE_MARKER)
  const debugOn = optBool(options, 'debug', false) || envFlag('DEEP9999_SKILL_DEBUG') === true
  setDebug(debugOn)

  if (optBool(options, 'version', false) || command === 'version') {
    process.stdout.write(`${readVersion()}\n`)
    return 0
  }
  if (optBool(options, 'help', false) || !command || command === 'help') {
    process.stdout.write(HELP)
    return 0
  }

  const root = resolveWorkspace(optString(options, 'root', undefined))

  // 运行记录：version/help 之外每次执行都记一条到 .deep9999-skill/runs.jsonl；发布包不输出
  const runLogOff =
    isRelease ||
    optBool(options, 'noRunLog', false) ||
    envFlag('DEEP9999_SKILL_RUN_LOG') === false
  const run = runLogOff
    ? null
    : beginRunLog(root, { command, argv: process.argv.slice(2), version: readVersion() })
  let exitCode = 1
  let failure
  try {
    exitCode = await runCommand(root, command, positional, options)
    return exitCode
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
    exitCode = 1
    throw error
  } finally {
    run?.finish({ exitCode, error: failure })
  }
}

main()
  .then((code) => {
    process.exitCode = code ?? 0
  })
  .catch((error) => {

    process.stderr.write(`错误：${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
