# 故障排查

| 现象 | 原因与处理 |
| --- | --- |
| `内置 Tree-sitter runtime 缺失` / `内置语法包缺失` | 安装目录不完整；重新执行 `install.mjs --force`，确认 `scripts/vendor/tree-sitter/` 存在 |
| `骨架来源：lightweight` | 当前扩展名没有内置语法包；用 `--whole` 或 `--symbol '$file$[s,e]'` 读取正文，或补内置对应语法包 |
| `未配置辅助 AI` | 主 AI 自行提取关键词后用 `scan --keywords "..."`；或配置 `.deep9999-skill/config.json` 的 `auxAi` |
| `辅助 AI 返回...不合法` | 检查模型/端点是否按提示词只输出 `{"needScan":...,"keywords":[...]}` JSON |
| `路径超出工作区，已拒绝` | `--path` 必须位于 `--root` 工作区内，且不能是敏感目录 |
| `该内容已在上文...不重复上传` | 台账去重；需要强制重读加 `--fresh` |
| `文件在读取后已发生变化` | 文件被外部修改；重新 `read` 后再 `patch`，或确认后加 `--force` |
| `old_start→old_end 在...内匹配到 N 段数据` | 收紧或加长 `old_start` / `old_end`，或调整 `middle_regex`，或改用更小 range / 更具体的 symbol |
| `找不到 old_start` / `不匹配 middle_regex` | 先 `read` 确认原文与缩进，再重试；不要凭记忆修改空白 |
| `找到 old_start，但找不到 old_end` / `old_start 与 old_end 不能相同` | 先检查：old_end 不能是 old_start 的子串/后缀；old_start 只写开头，old_end 只写结尾。old_start + 中间忽略的字符串 + old_end 是完整old_text。片段较短时也把开头与结尾分别写进 old_start / old_end。`old_start:"A\nB", old_end:"B"` → 改为 `old_start:"A", old_end:"B"` |
| `edits JSON 解析失败`（如 `Bad escaped character`） | JSON 不认 `\x27` / `\'`；单引号直接写 `'`，优先用 stdin heredoc 或 `--edits-file`（CLI 会自动尝试修复 `\xHH` 写法） |
| `不再使用 old_text / regex / ...` | 协议已改为 `old_start` + `old_end` + `new_text`（可选 `middle_regex`） |
| `range 格式不正确` | 直接复制 `read` 首行 `range[s,e]`（符号行切片输入写 `[s,e]`） |
| 看不到过程 | 加 `--debug` 或设置 `DEEP9999_SKILL_DEBUG=1`（日志在 stderr） |
| 过滤目录不对 | 查看 `cli.mjs filters`，编辑 `.deep9999-skill/filters.json` 的 `includes`/`extraExcludes` 或根目录 `.deep9999`，再 `filters refresh` |
| debug 出现 `core tiered ... fallback to built-in renderer` | vendor core 缺失或运行失败，已自动回退内置渲染；用 `node scripts/build-core-vendor.mjs` 重建 `scripts/vendor/deep9999-core/core.mjs`；`DEEP9999_SKILL_CORE=0` 可强制回退 |
| core 分级压缩与预期不一致 / `includes`、`--max-hits`、`--include-ignored` 不生效 | core 模式使用固定过滤与预算口径（仅合入 `filters.json` 的 `excludes`），详见 `references/scan-report.md`；需要旧行为时设 `DEEP9999_SKILL_CORE=0` |
