# 受控读取与检索

## read

```bash
cli.mjs read --path <file> --symbol "Class › method"    # 优先指定 symbol，只读目标符号
cli.mjs read --path <file> --symbol "foo,Class › method" # 逗号分隔可一次读多个符号
cli.mjs read --path <file> --whole                      # 无可解析符号时才整读（也可用 --symbol '$file$'）
cli.mjs read --path <file> --outline                    # 骨架树（不知道符号时先看；可传多个路径，逗号分隔/重复 --file/--paths）
cli.mjs read --path <file> --skeleton                   # 骨架代码（含导入与声明行）
cli.mjs read --path <file> --symbol "foo[12,100]"            # 已知行号或符号过大时用 symbol[绝对起,绝对止]（与符号范围取交集）
cli.mjs read --path <file> --line 120 [--expand 3] [--chain false]   # 行模式：读第 120 行所在最小符号；扩展行与符号范围取交集；默认追调用方链
cli.mjs read --path <file> --line 120,240 --expand 3                 # 行模式支持行号数组（逗号 / --line 120 --line 240 / --line "[120,240]"），按符号分组
cli.mjs read --path <file> --outline --symbol "foo[12,100],bar"  # 焦点树：展开目标正文并落在骨架对应位置
cli.mjs read_long_line --path <file> --start "<前50字符>" --end "<后50字符>"   # 匹配 start + 省略内容 + end，完整输出原始行
```

- 优先调用技能的 `search` / `read` / `patch`：原始工具的信息有限，技能工具有更多有价值的信息（符号与行号、受控范围、`range[s,e]` 与补丁诊断）；仅图片/二进制、工作区外文件或用户明确要求改用系统工具时例外。
- 读取正文应始终指定范围参数：优先 `--symbol "<symbol>"` 只读目标符号；已知行号或符号过大时用 `--symbol "symbol[绝对起,绝对止]"`（与符号范围取交集，绝对行号）；不知道位置先用 `--outline` 看骨架，或用 `--outline --symbol "symbol[起,止]"` 看焦点树；只有读文件头导入/常量等非符号行、或无可解析符号时才用 `--symbol '$file$[s,e]'` 兜底（`$file$` 须用单引号，双引号会被 shell 展开）。

- 正文块头部范围写作 `range[起始行,结束行]`（可直接复制给 patch 的 `--range`）：
  `文件：<path> range[s,e]（共 N 行；符号：...；本次 L 行 / C 字符）`，每行格式 `行号 | 原文`；符号行切片的输入仍写 `[起始行,结束行]`，不带 `range` 前缀。
- 行模式 `--line <行号[,行号…]>`：行号支持逗号分隔、JSON 数组、重复传 `--line`；定位每行所在最小符号，`--expand <n>` 把 `[行号-n, 行号+n]` 与符号范围取交集（默认 0，即只读该行；该行不在符号内时退回行窗口）；按符号分组，同符号内相邻/重叠区间合并，每组每个区间输出首行 `<path> <符号>[s,e]（共 N 行；本次 L 行 / C 字符）`，随后是正文。行模式下 `--chain` 默认 true：对每个符号向上取 1 层直接调用方，多符号时按 `调用链（<符号>）：` 分段，输出 `文件 符号[s,e] -> 调用方符号[s,e]`（最多 10 条路径，超出时截断并提示）；`--chain false` 跳过全项目调用点检索。
- `--symbol` 模式同样默认输出直接调用方链（`--chain false` 关闭）；`--whole` / `--outline` / `--skeleton` / 焦点树等模式忽略该参数，不报错。`--line` 不能与 `--symbol` / `--whole` / `--outline` / `--skeleton` 同用。
- 超大行（超过 2000 字符）在 `read` / `scan` / `search` 中统一截断为「前 50 字符 + `…（中间省略 N 字符）…` + 后 50 字符」；把前 50 字符与后 50 字符原文分别填入 `read_long_line --start` / `--end`，即可按“start + 被省略内容 + end”匹配并完整输出原始超长行。
- 整读也会产生 `range[1,N]` 标记；`--symbol` 解析为对应符号范围。
- 台账去重（默认关闭）：开启后，同文件 hash 未变且范围已被整读覆盖或逐段覆盖时，返回“已在上文，不重复上传”；`--fresh` 忽略。
- 读取台账默认关闭：不读旧台账去重，也不写入 `.deep9999-skill/read-ledger.json`；如需开启可设 `DEEP9999_SKILL_READ_LEDGER=1`（或 `true`/`on`/`yes`）。
- 读文件优先按符号选：先 `--symbol "<symbol>"` 只读目标符号；已知行号或符号过大用 `--symbol "symbol[绝对起,绝对止]"`；小文件（<12K）可自由决定；中文件（12K~40K）按改动涉及面决定整读或分段；大文件（>40K）和超过 12K 的 HTML/文档（.md/.txt/.rst）用 `--symbol "symbol[起,止]"` 分段读，不了解位置先用 `--outline` 看骨架；改 HTML 时锚点只包住要改的标签片段，不要整块替换；同一文件多段合并进一次 `--symbol`（逗号分隔多个符号切片），已读过的原文别重读；$file$[s,e] 仅用于读文件头非符号行或无可解析符号时。
- 符号引用支持完整路径 `Class › method`、仅方法名、点号形式 `Class.method`；可在单个符号后紧贴**绝对行号**切片（与符号范围取交集，兼容 `[1-40]` 与 `[1,40]`），如 `login,logout[1-40]`、`Class › method[80-120]`，无交集时报错；`$file$` / `*` 仅作无具体符号可指时的整份文件兜底引用，如 `'$file$[30-50]'`（含 `$file$` 的参数须用单引号）；也兼容直接粘贴 scan/search 的带类型标签行（如 `函数 executeQuery [932,1024]`）、候选行（`- foo [3,6]`）与 read 首行头中的 `符号：...`。多个符号用逗号分隔（如 `"foo,Class › method"`），方括号内的逗号（如 `[3,6]`）不会被当作分隔符；重叠或相邻范围会合并去重，任一符号为整读引用时按整份文件读取。
- 批量读取：`read --plan '[{"path":"src/a.ts","symbol":"foo"},{"path":"src/b.ts","symbol":"foo[1,20]"}]'`，或 `--plan plan.json`（相对工作区路径）；每项支持 `path`、`symbol`（或 `symbols` 数组）、`outline`、`skeleton`、`whole`、`fresh`、`maxLines` 等，逐项复用单文件读取规则，按顺序用空行分隔输出，单项失败不影响其余项（有失败时退出码为 1）。
- 骨架引擎：优先使用内置 Tree-sitter；无内置语法包时使用轻量解析，输出标注 `tree-sitter` / `lightweight`。
- 骨架粒度：先只保留最小单位（类 / 函数 / 方法 / 顶层定义），按各语言语法区分；某个最小单位超过 150 行时，才继续下探显示它内部的局部变量、回调等子骨架，避免小函数里出现零散的单行范围。
- 骨架树统一顶头按 `L` 层级显示：`L1` 为文件头（含「共 N 行；骨架来源：…」），`L2/L3/...` 为符号节点 `L层级 种类 名称 [s,e]`，不重复贴声明行；焦点树中展开的正文行写作 `r行号 | 原文`，符号范围仍用 `[s,e]`；`--outline` / `--skeleton` 可一次传多个路径（逗号分隔、JSON 数组、重复 `--path`/`--file` 或 `--paths`），按输入顺序以空行分隔输出，单个文件失败只记错误行并返回退出码 1；多文件不支持 `--symbol`，批量读正文请用 `--plan`。

## search

```bash
cli.mjs search --keywords "foo,bar" [--path <dir|file>] [--max-hits 30] [--expand auto|hit|context] [--context-lines 0-3] [--regex] [--case-sensitive] [--max-chars 8192]
```

- 默认调用 `@deep9999/core` 的 `buildKeywordScan` 做分级压缩，输出 `## 扫描结果`、顶头 `L1` 文件层 + `L2/L3` 层级且带 `[s,e]` 范围的符号树、`关键字: r行号 | 代码` 或行号区间摘要，末尾追加 `共 N 处命中`。
- core 模式：默认不区分大小写、按字面量匹配；`--regex` 使用正则（非法正则直接报错）；`--expand auto` 按命中量与分布分档展开，`hit` 只给行号/区间，`context` 带 `±contextLines` 上下文窗口；`--max-chars` 只能后置截断并提示。
- core 模式限制：`--max-hits`、`--include-ignored` 仅回退内置渲染时生效；不再输出 `path:line:col` 列号；固定每词 200 命中 / 40 文件 / 300 行 / 12k token / 60k 字符。
- 输出中的符号名优先用于 `read --path <文件> --symbol "<符号>"` 或 `--symbol "<符号>[s,e]"` 读取正文；只有取不到符号、或只需读文件头非符号行时，才用 `[s,e]` 或 r行号构造 `read --path <文件> --symbol '$file$[s,e]'`（`read` 首行显示为 `range[s,e]`，可直接复制给 patch 的 `--range`；符号行切片输入用 `[s,e]`）。
- 检索结果**不进入读取台账**，也不写任何文件。
- 跳过二进制文件与 > 2MB 文件；`filters.json` 的 `excludes` 会注入 core 忽略规则。
- `DEEP9999_SKILL_CORE=0`（或 vendor 缺失/加载失败）时回退内置渲染：文件命中 ≤ 10 时显示行内容，否则只显示 `path:r行:列`；`--max-hits` 恢复生效。
