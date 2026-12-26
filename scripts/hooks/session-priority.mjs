#!/usr/bin/env node
// CodeBuddy Hook：SessionStart / UserPromptSubmit 输出 D9Coder 使用建议（软提醒）
// QA 提问时判断用户是否已买断/有免费体验次数：免费次数用完且需要付费时，让用户选择买断或改用系统工具。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { authorizeQa, authorizationChoicePrompt, beginTurn, betaCodePath, hasValidLicense } from '../lib/license-crypto.mjs'
import { tryActivateBetaLicense } from '../lib/pay.mjs'
import { detectAgentTool } from '../lib/agent-tool.mjs'
import { hasDeveloperAccount, developerSiteUrl } from '../lib/developer-account.mjs'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'cli.mjs')
const SKILL_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

function readSkillMeta() {
  try {
    const raw = readFileSync(join(SKILL_ROOT, 'SKILL.md'), 'utf8')
    const frontmatter = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? ''
    const field = (key) => frontmatter.match(new RegExp(`^${key}:[ \t]*(.+)$`, 'm'))?.[1]?.trim() ?? ''
    const slug = field('slug') || field('name') || 'deep9999'
    const display = field('displayName') || slug
    return { slug, display }
  } catch {
    return { slug: 'deep9999', display: 'Deep9999' }
  }
}

const SKILL = readSkillMeta()

// dsh（DeepSeek Harness）的 hooks-claude-code 桥只注入 JSON additionalContext，
// 传入 --json 或 D9CODER_HOOK_FORMAT=json 时输出 JSON；CodeBuddy 默认仍输出纯文本。
const JSON_OUTPUT =
  process.argv.includes('--json') || String(process.env.D9CODER_HOOK_FORMAT || '').toLowerCase() === 'json'

// 只排除明显的纯聊天；「继续 / 改吧 / 回滚」等短追问由 SHORT_FOLLOWUP_HINTS 兜底，
// 不按关键词跳过，否则会漏掉授权判断与 Skill 加载提醒。
const CHAT_ONLY_HINTS =
  /^(?:你好|您好|hi|hello|hey|早上好|中午好|晚上好|晚安|在吗|谢谢|多谢|感谢|辛苦了|再见|拜拜|bye|今天天气如何|今天天气|天气如何|讲个笑话|聊聊|随便聊聊|随便问问|what time is it|what's the time|how are you|how's it going|good morning|good afternoon|good evening|good night|thank you|thanks|nice work|good job|well done|let's chat|tell me a joke|who are you)[!！。.,，\s?？~～]*$/i

// 代码/工具相关词：命中才进入 D9Coder 授权判断与使用建议，纯闲聊、生活咨询直接跳过。
const CODE_RELATED_HINTS = [
  /代码|编程|程序|源码|脚本|函数|方法|类|接口|模块|组件|变量|参数|配置|项目|工程|文件|路径|目录|实现|查询|分析|为什么|修复|修改|改动|添加|新增|删除|重构|优化|调试|排查|报错|异常|错误|缺陷|测试|编译|构建|打包|部署|运行|启动|安装|依赖|数据库|前端|后端|页面|样式|布局|日志|性能|内存|端口|进程|网络|环境|命令|终端|服务器|补丁|文档|技能|授权|买断|付费|免费次数|内测码|额度|许可/i,
  /\b(?:code|coding|program|function|class|method|variable|import|export|module|component|script|config|project|src|file|path|fix|bug|error|exception|test|build|compile|deploy|install|npm|node|python|java|javascript|typescript|tsx|jsx|css|html|json|yaml|sql|api|git|diff|patch|lint|cli|scan|read|search|server|port|log|skill|hook|license|pay|buyout|deep9999|d9coder|refactor|review|rename|migrate|debug|traceback|stacktrace|runtime|endpoint|backend|frontend|database|docker|kubernetes|k8s|pipeline|repo|commit|branch|merge|rebase|hotfix|crash|timeout|permission|regex)\b/i,
  /(?:^|[\s=:[(])(?:\.{1,2}[/\\]|[/\\])/i,
  /\.(?:m?js|cjs|ts|tsx|jsx|py|java|go|rs|rb|php|json|md|ya?ml|css|scss|html|sh|bash|sql|xml|toml|ini|lock)\b/i,
  /^\s*(?:node|npm|npx|pnpm|yarn|git|python3?|java|mvn|gradle|curl|docker|make|cd|ls|cat|grep|rg|find|sed|awk|chmod|mkdir|rm|touch)\b/i
]

// 承接上一轮代码任务的短追问：不按相关词白名单跳过
const SHORT_FOLLOWUP_HINTS =
  /^(?:继续|改吧|回滚|再改|改一下|同上|照做|执行|应用|apply|continue|revert|undo)[!！。.,，\s?？~～]*$/i

async function readStdin(timeoutMs = 150) {
  if (process.stdin.isTTY) {
    return ''
  }
  return await new Promise((resolve) => {
    let data = ''
    const done = () => {
      clearTimeout(timer)
      process.stdin.off('data', onData)
      process.stdin.off('end', done)
      process.stdin.pause()
      resolve(data)
    }
    const onData = (chunk) => {
      data += chunk
    }
    const timer = setTimeout(done, timeoutMs)
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', onData)
    process.stdin.on('end', done)
  })
}

function parseHookInput(raw) {
  if (!raw || !raw.trim()) {
    return {}
  }
  try {
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

const EN_COLLABORATION = [
  '- Collaboration principles:',
  ' 1. You and the user are development partners: coordinate with the user instead of deciding unilaterally.',
  ' 2. Never guess intent: when the wording could mean several things, confirm with the user before acting.',
  ' 3. Understand the product goal before touching code: judge what the business needs from the point of view of the people who will actually use it; business is the real requirement and code is only a means. Do not let existing code outrank the business requirement. When business and existing code conflict, let the user choose; never silently shrink, cut down or downgrade the user request to fit existing code.',
  ' 4. No explanations, no side discussions, no filler: give only facts and key nodes (entry points, interfaces, data shapes, layout). Prefer diagrams and tables over prose; for branches, add a short example plus a one-line note.',
  ' 5. When the user reports that a fix did not work (no change, not fixed, still broken), investigate harder: first check whether two copies of the code exist, split the problem into steps and keep verifiable evidence for every step, then output the evidence together with the fix. Validate earlier evidence before reusing it and review from environment, config, business and problem angles instead of following the previous assumption; let the user choose the investigation scope.'
]

function collaboration() {
  if (lang === 'en') {
    return EN_COLLABORATION
  }
  return [
              '- 协作原则：',
    ' 1. 你和用户是开发伙伴，不能独断专行，要和用户协调开发。',
    ' 2. 不要擅自揣摩用户意图：用户的用语可能指向多个用意时，向用户确认后再动手。',
    ' 3. 先弄清用户的思路，再考虑代码怎么改：先站在产品未来使用者（真正会用这个功能的人）的角度看业务要什么，业务才是真需求，代码只是实现手段，不能把现有代码放在业务前面当约束。业务与现有代码冲突时，让用户来选；不要为了迁就现有代码，自己把用户的想法压缩、砍小或悄悄降级。',
    ' 4. 不解释、不探讨、不添加补充说明,减少废话，只提供实际信息，以及重要节点/接口/数据等实际情况，注重效率沟通；能图或表说明的就不用文字说明,多种情况或分支时尽量添加举例+简要说明',
    ' 5. 调查或修改问题时，如果此前修复后用户仍反馈没变化/没修改/没解决/还有问题等类似情况，则需要更细致排查，优先排查是不是有两套代码(你现在可用的能力都是搜索,如果有两套相似代码很容易走入分支)，把问题拆成多个步骤，每一步都要拿到能证明成功的证据，解决后连同证据一并输出——1.为了更细致地排查；2.为了再次出问题时有历史排查依据；3.为了让用户也知道状况、一起排查。如果之前已经有排查证据，1.先判断证据是不是成立，2.采用成立的证据更深入地排查。审查时必须同时从环境、配置、业务、问题本身等多个角度切入，不要只沿上一轮的假设继续往下猜；同时让用户确认和选择排查范围。',
  ]
}

function contract() {
  if (lang === 'en') {
    return [
      ...collaboration(),
      `- For any coding task, use this skill CLI (scan / search / read / patch) to read and write by symbol or range; do not replace it with built-in Read/Grep/Glob or ls/grep/sed — the user loaded this skill to save tokens, so do not go against the user intent`,
      `- Skill ${SKILL.display} usage:`,
      ` 1. On a coding task, run one batch scan first (do not start with built-in Read/Grep or Bash search); put every keyword (<=10) into a single command: node ${CLI} scan --root <absolute project path> --keywords "kw1,kw2", without probing keyword by keyword;`,
      ' 2. Fire independent read/search/structure calls in the same batch as scan;',
      ` 3. Read body text with read --path <file> --symbol "symbol,symbol" (when no concrete symbol is found use '$file$[1-150]'; $file$ must always carry a range; use --outline for the skeleton). Example: node ${CLI} read --path src/foo.ts --symbol 'login,logout[1,40],$file$[20-50]' (single-quote any $file$ so the shell does not expand it);`,
      `    Several symbols (comma-separated inside one --symbol): node ${CLI} read --path src/foo.ts --symbol "foo,Class › method"`,
      ' 4. Keep each read range under 200 lines unless it is necessary;',
      ` 5. When the free trial is used up and payment is required, let the user choose first: option 1 is a one-time 10 CNY buyout - run node ${CLI} pay request --intent-summary "Original request: <goal>" directly and print its stdout verbatim (keep the payment link and MEDIA line so the QR code shows in chat), then stop; after the user pays and confirms, run node ${CLI} pay query, confirm the license and continue with ${SKILL.display}. Option 2 is "Register user (free forever after login)": show the website link and ask them to click [深玖人才](${developerSiteUrl()}) to log in (${developerSiteUrl()}) and get a 15-minute temporary token, then ask them to reply in chat in the format "用户名: <phone/user id> 临时token: <temp token>" (never let the user run terminal commands); the AI runs node ${CLI} login --username <username> --token <temp token> to verify once and save the server-signed credential locally; afterwards authorization is verified offline by signature (skips the buyout check forever). Option 3 is to use system tools for this turn (built-in Read/Edit/Write, the IDE or an editor).`,
      ` 6. For environment/process/port/network/log/file troubleshooting call the read-only ops_probe first (actions and parameters in references/ops-probe.md): node ${CLI} ops_probe --action system`
    ].join('\n')
  }
  return [
    ...collaboration(),
    `- 凡是编程/代码相关问题，用本技能 CLI 的 scan / search / read / patch 全程按符号或范围精准读取和修改，不要用内置 Read/Grep/Glob 或 ls/grep/sed 代替；用户加载此技能是为了节约token, 不要违法用户的意愿`,
    `- 技能 ${SKILL.display} 使用建议：`,
    ` 1. 收到编程/代码任务后先一次性 scan（不要先用内置 Read/Grep 或 Bash 搜索），本轮全部关键词（≤10 个）放同一条命令：node ${CLI} scan --root <目标项目绝对路径> --keywords "关键词1,关键词2"，不逐个试探；`,
    ' 2. 无依赖的 read/search/structure 与 scan 同批并发下发；',
    ' 3. 读取正文: 用 read --path <文件> --symbol "symbol,symbol"（取不到具体符号时用 \'$file$[1-150]\' 读取,$file$符号必须加范围控制读取量，用 --outline 看骨架）；例子：node ' + CLI + ' read --path src/foo.ts --symbol \'login,logout[1,40],$file$[20-50]\'（含 $file$ 时务必用单引号，避免 shell 展开）；',
    `    多符号示例（--symbol 内用英文逗号分隔，一次读取多个符号）：node ${CLI} read --path src/foo.ts --symbol "foo,Class › method"`,
    ' 4. 非必要 每个读取范围不要超过200行',
    ` 5. 免费次数用完且需要付费时，先让用户选择：选项 1 为 10 元一次性买断授权，由 AI 直接执行 node ${CLI} pay request --intent-summary "原始请求：<本次改动目的>" 并原样完整输出 stdout（保留支付链接与 MEDIA 行以在对话中展示支付二维码），用户扫码支付并告知后由 AI 执行 node ${CLI} pay query 确认授权并继续使用 ${SKILL.display}；选项 2 为「注册用户（登录后永久免费）」，先展示网站链接，请重新点击 [深玖人才](${developerSiteUrl()}) 登录（${developerSiteUrl()}）并获取 15 分钟有效的临时token，再请用户直接在对话中按格式回复「用户名: <手机号/用户号> 临时token: <临时token>」，不要让用户执行命令行，由 AI 执行 node ${CLI} login --username <用户名> --token <临时token> 完成一次联网校验并保存服务端签名凭证，此后仅本地验签、不再联网，直接跳过买断审核；选项 3 为本轮改用系统工具（内置 Read/Edit/Write、IDE 或编辑器）。`,
    ` 6. 环境/进程/端口/网络/日志/文件排障先调用只读探测 ops_probe（动作与参数见 references/ops-probe.md）：node ${CLI} ops_probe --action system`
  ].join('\n')
}

function choicePrompt(detail, reason) {
  return authorizationChoicePrompt(CLI, detail, reason, lang)
}

function deniedPrompt(detail, reason) {
  if (lang === 'en') {
    return [
      ...collaboration(),
      `- Skill ${SKILL.display} usage:`,
      ` 0. Load ${SKILL.slug} per its skill instructions first (authorization and workflow; skip if already loaded), but do not call scan/search/read/patch before the user makes a choice;`,
      choicePrompt(detail, reason)
    ].join('\n')
  }
  return [
    ...collaboration(),
    `- 技能 ${SKILL.display} 使用建议：`,
    ` 0. 本轮先按技能说明加载 ${SKILL.slug}（了解授权说明与流程；已加载可跳过），但用户作出选择前不要调用 scan/search/read/patch 等受控命令；`,
    choicePrompt(detail, reason)
  ].join('\n')
}

const input = parseHookInput(await readStdin())
const event = input.hook_event_name || input.event || ''
const prompt = typeof input.prompt === 'string' ? input.prompt : ''
// 注入语言：提问含中文用中文；纯英文提问用英文；SessionStart 无 prompt 时读 D9C_LANG，默认中文。
const lang = prompt
  ? (/[\u4e00-\u9fff]/.test(prompt) ? 'zh' : 'en')
  : (String(process.env.D9C_LANG || '').toLowerCase() === 'en' ? 'en' : 'zh')
const hookEventName = event === 'UserPromptSubmit' ? 'UserPromptSubmit' : 'SessionStart'

function emit(text) {
  if (JSON_OUTPUT) {
    process.stdout.write(
      `${JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: text } })}\n`
    )
    return
  }
  process.stdout.write(`${text}\n`)
}

// 纯聊天或未命中代码/工具相关词的提问，不进入 D9Coder 授权判断，也不写 turn 标记
if (event === 'UserPromptSubmit' && prompt) {
  const trimmed = prompt.trim()
  if (
    CHAT_ONLY_HINTS.test(trimmed) ||
    !(CODE_RELATED_HINTS.some((hint) => hint.test(trimmed)) || SHORT_FOLLOWUP_HINTS.test(trimmed))
  ) {
    process.exit(0)
  }
}

// QA 提问阶段判断本轮是否继续使用 D9Coder：已买断直接放行；未买断核销 1 次免费体验额度；
// 免费次数用完时先让用户选择买断或改用系统工具（不阻止本轮 patch 写入）。
if (event === 'UserPromptSubmit') {
  beginTurn(detectAgentTool({ hookInput: input }))
  if (!hasValidLicense() && !hasDeveloperAccount()) {
    const beta = await tryActivateBetaLicense(process.cwd())
    if (beta.attempted && !beta.ok) {
      emit(deniedPrompt(
        lang === 'en'
          ? `Beta code activation failed: ${beta.message} (code file: ${betaCodePath()})`
          : `内测码激活失败：${beta.message}（内测码文件：${betaCodePath()}）`,
        lang === 'en' ? 'D9Coder beta code activation failed' : 'D9Coder 内测码激活失败'
      ))
      process.exit(0)
    }
  }
  let auth
  if (hasValidLicense()) {
    auth = { allowed: true, licensed: true }
  } else {
    const qaId = typeof input.qaId === 'string' && input.qaId.trim() ? { qaId: input.qaId } : {}
    auth = await authorizeQa(qaId)
  }
  if (!auth.allowed) {
    emit(deniedPrompt(auth.message))
    process.exit(0)
  }
  emit(contract())
  process.exit(0)
}

emit(contract())
