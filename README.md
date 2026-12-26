# D9Coder

[![CI](https://github.com/nhl37/deep9999-skill/actions/workflows/ci.yml/badge.svg)](https://github.com/nhl37/deep9999-skill/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[English](README.en.md) | 中文

能力1: 优化AI编程过程中的token消耗, 能优化到原来的30~50%. 每行代码修改成本能达到 ¥0.001/行
能力2: 进行了逻辑优化,  提升AI的思考速度, 能达到原来的70%时间左右(估算)

## 收费模式（本机买断）

- 免费体验次数用完且需要付费时，一次付费 10 元，本机永久授权：付一次后本机所有 patch 直接写入，不再按 QA、按轮或按文件收费，也不需要联网。
- 每次用户提问（QA）时由 hook 检查买断授权与免费体验次数；未买断且免费次数用完时，先让用户选择：主动买断后继续使用技能，或本轮改用系统工具（不使用 D9Coder 的查询分析修改）。`patch` 本身不再因未买断阻止写入。
- 首次使用前可执行 `node scripts/cli.mjs license` 查看状态。
- 授权校验、免费体验核销与买断共用 `POST /api/public/usage/count`，用 `intent=verify` / `intent=consume` / `intent=purchase` 区分；各模式都传 `userId`。
- 未买断时执行 `node scripts/cli.mjs pay request` 发起支付，用户扫码后执行 `node scripts/cli.mjs pay query` 确认。
- 授权经 AES-GCM 加密保存在 `~/.d9coder/license.enc`（跨项目、跨 IDE、重装 Skill 都不丢，仅重装系统或删文件才需重新购买）；本机身份在 `~/.d9coder/identity`，免费次数状态在 `~/.d9coder/usage.json`。
- 支付走支付宝 AI 付 Machine Pay（HTTP 402），服务端验付后签发永久 RSA2 授权；客户端只做本地校验，懂技术的用户可绕过——10 元档位以"不愿费劲"为门槛。
- 可选 `auxAi` API Key 只用于 `scan --query` 辅助关键词提取；费用由用户自己的模型服务商承担。
- AI 编程对话本身的模型 / CodeBuddy Credits 费用由用户自己承担。

## 安装

```bash
node scripts/install.mjs                 # 安装到 ~/.codebuddy/skills/d9coder 与 ~/.workbuddy/skills/d9coder（不修改 CodeBuddy settings.json）
node scripts/install.mjs --target workbuddy
node scripts/install.mjs --scope project --root /path/to/workspace
node scripts/install.mjs --force         # 覆盖已有安装
node scripts/install.mjs --force --symbol deep9999   # 指定安装符号为 deep9999（可选 d9coder，默认 d9coder）
```

`--symbol`（别名 `--name`、`--slug`）决定安装目录名，并把 `SKILL.md` 中的 `name`/`slug`/`displayName` 同步切换为对应变体；授权路径 `~/.d9coder/` 保持不变，因此两个符号共享本机买断授权。

> 安装脚本只复制技能文件，不注册 `SessionStart` / `UserPromptSubmit` hook，也不会改动 `~/.codebuddy/settings.json`，因此市场技能开关关闭后不会被 hook 重新拉起。

### 本地加载

项目内加载（CodeBuddy / WorkBuddy 会读取工作区技能目录）：

```bash
node scripts/install.mjs --scope project --root /path/to/workspace --target both --force
# 安装结果：/path/to/workspace/.codebuddy/skills/d9coder 与 /path/to/workspace/.workbuddy/skills/d9coder
# 加 --symbol deep9999 则安装到 skills/deep9999
```

### DeepSeek Harness (dsh) 安装与 Hook

```bash
skillhub install d9coder --dir ~/.agents/skills   # dsh 也会读取 ~/.dsh/skills、项目 .agents/skills / .dsh/skills
```

dsh 的 `skill-filesystem` 会加载上述技能根目录下的 `SKILL.md` 及脚本；CLI 命令与 CodeBuddy 相同，直接通过 shell 执行 `node <技能目录>/scripts/cli.mjs ...`。dsh 不会自动执行技能自带的 hook，需要启用实验桥插件 `@deepseek-ai/dsh-hooks-claude-code` 并手动配置：

```bash
dsh plugin --profile web add @deepseek-ai/dsh-hooks-claude-code @deepseek-ai/dsh-hook-protocol
```

写入 hooks 配置（如 `~/.dsh/d9coder-hooks.json`）；**命令末尾必须带 `--json`**，因为 dsh 只把 JSON 的 `hookSpecificOutput.additionalContext` 注入模型上下文，纯文本 stdout 会被忽略：

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "node /home/<用户>/.agents/skills/d9coder/scripts/hooks/session-priority.mjs --json", "timeout": 30 }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "node /home/<用户>/.agents/skills/d9coder/scripts/hooks/session-priority.mjs --json", "timeout": 30 }] }
    ]
  }
}
```

再把桥插件挂进 profile 的 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`（默认 `$DSH_HOME` 为 `~/.dsh`，`dsh web` 的 profile 为 `web`），重启 dsh 生效：

```yaml
- insert:
    - id: d9coder-hooks
      name: '@deepseek-ai/dsh-hooks-claude-code'
      config:
        configPath: /home/<用户>/.dsh/d9coder-hooks.json
```

配置后 `SessionStart` 注入协作原则与使用建议，`UserPromptSubmit` 按代码相关提问触发授权/免费次数核销并在需要付费时提示买断；已买断时仍为纯本地校验。若 dsh 沙箱拦截写 `~/.d9coder/` 或访问 `www.deep9999.com`，需要放开对应权限，否则在线核销失败时只按本地剩余免费次数兜底。

#### dsh 日志与 QA 查看

dsh 会话日志保存在 `~/.dsh/sessions/--<项目路径编码>--/<session-id>/session.v4.jsonl.zstd`（Zstandard 压缩的 JSONL 事件流，含 `user/message` 注入、`assistant/message`、`tool/call`、`tool/result` 等事件）。`d9coder-qa` / `deep9999-qa` 已直接支持读取该来源：

```bash
deep9999-qa --source dsh --sessions      # 列出当前项目的 dsh 会话
deep9999-qa --source dsh --qa latest     # 查看 dsh 最近一条 QA 日志
deep9999-qa --source auto --qa latest    # 合并 codebuddy/workbuddy/dsh 会话（默认）
```

输出顶部的 `系统注入` 行会列出 dsh 内置上下文注入（`runtime-context` / `skill-catalog` / `time-context`）；只有配置并启用了 `hooks-claude-code` 桥插件后，d9coder 的协作原则与授权提示才会出现在模型上下文里。

### 打包与 SkillPay 上传

```bash
node scripts/package.mjs                          # 默认输出 dist/d9coder-<version>.zip 与 dist/deep9999-<version>.zip
node scripts/package.mjs --out /tmp/packages      # 指定输出目录，仍打出两个包
node scripts/package.mjs --stage /tmp/D9Coder-clean  # 只生成 d9coder/ 与 deep9999/ 两个白名单干净目录
node scripts/package.mjs --skillhub               # 依次发布 d9coder 与 deep9999 两个变体
node scripts/package.mjs --trae                   # 额外产出 TRAE 平铺包 dist/trae/<slug>-<version>.zip
```

每次打包同时产出两个变体：`d9coder`（`slug: d9coder`）与 `deep9999`（`SKILL.md` frontmatter 中 `name: deep9999`、`slug: deep9999`、`displayName: Deep9999`）；两者共用同一套脚本内容与授权路径 `~/.d9coder/`。

### TRAE 导入与 Hook

`--trae` 在原有 SkillPay 包之外**追加** `<out>/trae/<slug>-<version>.zip`：zip 根目录直接包含 `SKILL.md`（TRAE 导入要求），文件内容与默认包完全一致。也可用 `--stage` 生成的干净目录直接复制到 `<workspace>/.trae/skills/<slug>`（全局：`~/.trae-cn/skills/<slug>`）。

TRAE 不会自动注册技能自带的 hook。若需每次提问注入协作/使用提示并核销免费体验次数，在 TRAE「设置 > Hooks」创建全局（`~/.trae-cn/hooks.json`）或项目（`<project>/.trae/hooks.json`）配置：

```json
{
  "version": 1,
  "hooks": {
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node /实际路径/skills/d9coder/scripts/hooks/session-priority.mjs",
            "timeout": 30
          }
        ]
      }
    ]
  }
}
```

`command` 必须指向技能目录内的该脚本（脚本按自身路径推导 `cli.mjs` 与 `SKILL.md`）；若 hook 运行在沙箱中需切到「本地自动运行」并信任目录，否则读不到 `~/.d9coder/license.enc`。

`package.mjs` 会按 SkillPay 限制校验干净包：总原始体积不超过 3MB、单文件不超过 512KB、`SKILL.md` 不超过 200 个；超限直接拒绝打包。安装与打包共用排除规则：不包含 `tests`、`.deep9999-skill` 状态目录、`node_modules`、`.env`/`.env.*`、`*.pem`/`*.key` 等密钥文件、`dist`、`.screenshots`、`secrets`。付费所需的 `scripts/lib/pay.mjs`、`scripts/lib/license-crypto.mjs` 会随包分发。

发布包只内置体积小于 512KB 的常用语法文件（Python/Java/Go/YAML/HTML/CSS/JSON/TOML/embedded_template）。TypeScript、JavaScript、Rust、C、PHP 等较大的 grammar 不内置，运行时从项目、用户目录或常见全局目录探测，找不到则回退轻量解析；源码仓库保留完整语法文件。

## 快速开始

```bash
node scripts/cli.mjs scan --keywords "createServer" --debug
node scripts/cli.mjs structure --path src --depth 2
node scripts/cli.mjs evidence --scope runtime,artifacts --paths src/server.ts
node scripts/cli.mjs read --path src/server.ts --symbol "createServer" --debug   # 优先指定 symbol 读取
node scripts/cli.mjs read --path src/server.ts --whole                           # 取不到具体符号时才整读（等价于 --symbol '$file$'）
node scripts/cli.mjs read --path src/server.ts --outline                         # 不知道符号时先看骨架
node scripts/cli.mjs read_long_line --path src/server.ts --start "aaaaaaaa..." --end "dddddddd..."
echo '{"edits":[{"old_start":"const port =","old_end":"3000","new_text":"const port = 8080"}]}' \
  | node scripts/cli.mjs patch --path src/server.ts --range "range[1,20]"
```

完整工作流、参数与约束见 [SKILL.md](SKILL.md) 与 `references/`。

## 环境排障（ops_probe）

排查系统、进程、端口、网络/镜像连通性、日志、本机文件/目录、应用数据目录或等待安装/下载进度时，AI 调用只读探测命令 `ops_probe`，不要用 `ps`/`ss`/`ls`/`find`/`grep`/`cat`/`tail`/`curl` 等 shell 命令替代：

```bash
node scripts/cli.mjs ops_probe --action system
node scripts/cli.mjs ops_probe --action process --pattern "node|python" --limit 20
node scripts/cli.mjs ops_probe --action port --port 3000
node scripts/cli.mjs ops_probe --action file --path "src/*.json" --mode search --pattern "port"
node scripts/cli.mjs ops_probe --action log --path "~/.pm2/logs/app.log" --lines 100 --pattern error
```

支持 system/process/port/http/log/file/app/wait 八类动作，也可用 `--args '<json>'` 传完整参数；动作与参数说明见 `references/ops-probe.md`。只读采集事实，不执行安装或修改操作。

## 补丁写入

```bash
node scripts/cli.mjs patch --path src/server.ts --range "range[1,20]"
```

`patch` 先做本地校验：锚点唯一性、台账 hash、dry-run 预览；授权/收费判断在 QA 提问阶段由 hook 完成，`patch` 本身不再因未买断而阻止写入。`--dry-run` 仅预览不写入。退出码：`0` 成功；`1` 失败或部分失败。

## scan / search: 会优化AI的锁定代码的检索流程
## 测试

```bash
npm test
```

测试覆盖本地扫描/读取/补丁写入、SkillPay 包体限制与支付残留检查，以及本地安装加载验证；不发起真实付款。



## 状态目录

工作区内 `.deep9999-skill/`：

- `filters.json`：自动生成的过滤目录配置
- `read-ledger.json`：读取台账（去重与补丁前 hash 校验）
- `runs.jsonl`：运行记录（每次 CLI 调用的命令、脱敏参数、耗时、退出码、stdout 字节数与错误）；仅开发区默认输出，发布包不输出
- `config.json`（可选）：`auxAi`（仅用于 `scan --query` 辅助关键词提取）

默认模式：源码开发区 `debug=1`（stderr 输出调试日志）且写 `runs.jsonl`；发布包（安装目录与发布 zip 内含 `scripts/.release`）`debug=0` 且不写 `runs.jsonl`。显式 `--debug` / `DEEP9999_SKILL_DEBUG=1` 仍可临时开启调试。

## 开源协议与贡献

本项目以 [MIT](LICENSE) 许可开源；`scripts/vendor/tree-sitter/` 中的第三方组件保留各自原始许可（见 `scripts/vendor/tree-sitter/LICENSE.*`）。

源码开源与[收费模式](#收费模式本机买断)并存：客户端授权校验仅作可用性保护，服务端签名是真正的授权门槛。

欢迎提交 Issue 与 PR，参见 [CONTRIBUTING.md](CONTRIBUTING.md)、[SECURITY.md](SECURITY.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
