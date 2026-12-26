# 补丁协议（old_start / old_end / new_text）

与本地软件 `file_write_patch` 协议一致。

## 输入

```json
{
  "edits": [
    {
      "old_start": "const port =",
      "old_end": "3000",
      "new_text": "const port = 8080"
    },
    {
      "old_start": "function renderSkins() {",
      "middle_regex": "route\\.map|skins",
      "old_end": "已清空路线 Lv",
      "new_text": "function renderSkins() {\n  return []\n}"
    },
    {
      "old_start": "import './",
      "old_end": "theme.css'",
      "new_text": "import './dark.css'"
    },
    {
      "old_start": ".card {\n  color: red;",
      "old_end": "background: #fff;\n}",
      "new_text": ".card {\n  color: blue;\n  background: #fff;\n}"
    },
    {
      "old_start": "<div class=\"card\">",
      "old_end": "</div>",
      "new_text": "<section class=\"card\">\n  <span>hi</span>\n</section>"
    },
    {
      "old_start": "\"enabled\": ",
      "old_end": "false",
      "new_text": "\"enabled\": true"
    },
    {
      "old_start": "import './a.css'\n",
      "old_end": "import './b.css'\n",
      "new_text": ""
    }
  ]
}


```

- 可传 `--edits '<json>'`、`--edits-file edits.json` 或 stdin；`{"edits":[...]}` 与裸数组都接受。
- 优先用 stdin heredoc 或 `--edits-file` 传 `edits`，避免 shell 引号转义；JSON 字符串里的单引号直接写 `'`，不要写 `\x27` 或 `\'`（JSON 不支持 `\x` 转义，合法的 Unicode 写法是 `\u0027`）。CLI 会在解析失败时尝试修复 `\xHH` / `\'` 这类常见误写。
- 示例：

  ```bash
  cat <<'EOF' | node scripts/cli.mjs patch --path src/server.js --range "range[1,20]"
  {"edits":[{"old_start":"const port =","old_end":"3000","new_text":"const port = 8080"}]}
  EOF
  ```
- 每项包含：
  - `old_start`（必填字符串）：旧文本起点锚点，纯文字逐字匹配。
  - `old_end`（可选字符串，按符号删除时除外）：旧文本终点锚点，纯文字逐字匹配；不写或传空字符串 "" 时按空字符串处理，表示只替换 `old_start` 本身。
  - `new_text`（必填字符串）：替换 `old_start` 到 `old_end` 整段匹配内容的新文本（纯字面量，不支持 `$1` 等反向引用）；按符号删除时为空或不给。
  - `middle_regex`（可选字符串）：只约束 `old_start` 结束到 `old_end` 起点之间的内容（JS 正则，自动带 `s` 标志使 `.` 可跨行；JSON 字符串中反斜杠要双写）；不传表示中间任意跨行内容。
- 删除整个符号：`old_start` 固定为 `"$delete symbol$"`，顶层用 `--symbol` 指定具体符号；`new_text` 为空或不给；不能删整份文件（`$file$`），也不能配 `--range`。
- 已移除字段：`old_text`、`regex`、`old_text_start`、`old_text_end`、`start_line`、`end_line`、`expect_first_line`、`expect_last_line`，以及 `$delete lines$`；传入会直接报错。
- `old_start` 与 `old_end` 不能完全相同；old_end 不能是 old_start 的子串/后缀；old_start 只写开头，old_end 只写结尾。old_start + 中间忽略的字符串 + old_end 是完整old_text。单字段最多 200000 字符，一次最多 32 项。

### 锚点位置示例

old_end 不能是 old_start 的子串/后缀；old_start 只写开头，old_end 只写结尾。old_start + 中间忽略的字符串 + old_end 是完整old_text。

错误（`old_end` 是 `old_start` 的子串/后缀）：

```json
{
  "old_start": "    monsterAttack:'monster_attack.wav',\n    bossAttack:'boss_attack.wav'",
  "old_end": "    bossAttack:'boss_attack.wav'",
  "new_text": "..."
}
```

正确（`old_start` 只保留开头，`old_end` 单独落在结尾）：

```json
{
  "old_start": "    monsterAttack:'monster_attack.wav',",
  "old_end": "    bossAttack:'boss_attack.wav'",
  "new_text": "..."
}
```

锚点规则同上：old_end 不能是 old_start 的子串/后缀；old_start 只写开头，old_end 只写结尾。old_start + 中间忽略的字符串 + old_end 是完整old_text。

## 顶层作用域

- `--symbol` 与 `--range` **互斥**，同时给出会直接报错；都不给则作用域为整份文件。
- `--range` 是字符串，直接复制 `read` 结果首行的 `range[12,100]` 写成 `"range[12,100]"`（也兼容直接传 `[12,100]`、大小写与 `[` 前空格），但**不支持用数字另行计算填写**。
- 直接复制 read 首行 `文件：<path> range[s,e]` 里的 `range[s,e]` 填进 `--range`；禁止用 sed -n '195,237p' 或行号计算或反推。
- `--symbol` 支持完整符号路径、名称或 `$file$`。
- 按符号删除时只能用 `--symbol` 且不能是 `$file$`。

## 匹配规则

1. `old_start`、`old_end` 都是纯文字锚点，不解释正则元字符；匹配区间从 `old_start` 起点到最近的 `old_end` 终点（含两端）。
2. old_end 不能是 old_start 的子串/后缀；old_start 只写开头，old_end 只写结尾。old_start + 中间忽略的字符串 + old_end 是完整old_text。
3. 可选 `middle_regex` 只约束两锚点之间的内容；最近一个可用 `old_end` 不满足时继续向后找下一个 `old_end`。
4. 作用域内恰好 1 处匹配才生效；匹配到 2 处及以上则拒绝该处修改并提示收紧或加长锚点、调整 `middle_regex` 或改用更小范围。
5. 作用域内 0 处匹配时自动回退到整文件检索，整文件必须也恰好 1 处；成功时在结果中明确说明原因并给出实际写入行号。
6. 符号无法定位或 range 超出文件时同样走整文件唯一匹配回退。
7. 多处修改按数组顺序依次应用；每处独立成功或失败，失败不影响其他处；全部完成后统一报告。按符号删除的范围不能互相重叠。

协议说明原文（供提示词使用）：

> 局部改文件，只写改动片段。edits 每项写 old_start + old_end + new_text：old_start、old_end 都是纯文字锚点（逐字匹配，不解释正则元字符，无需转义），匹配区间从 old_start 起点到最近的 old_end 终点（含两端），整段替换为 new_text（纯字面量，不支持反向引用）。关键：old_end 不能是 old_start 的子串/后缀；old_start 只写开头，old_end 只写结尾。old_start + 中间忽略的字符串 + old_end 是完整old_text。两锚点不能完全相同。可选 middle_regex 只约束 old_start 结束到 old_end 起点之间的内容（JS 正则，自动带 s 标志使 . 可跨行，两锚点重叠时该区间为空串，JSON 字符串中反斜杠要写成 \\）；不传表示中间任意跨行内容。JSON 字符串中单引号直接写 '，不要写成 \x27。old_start..old_end 区间在当前作用域内必须恰好匹配 1 处，越短越省 token。作用域用顶层 symbol 或顶层 range 二选一（同级互斥，不能同时给；优先用 symbol 或 range，两者都拿不到时才用整份文件——不传 symbol/range，或 symbol="$file$"，不要一律用整份文件）：range 必须是把之前 read 结果文件名末尾的 [12,100] 加上 range 前缀得到的字符串（如 "range[12,100]"，不能自行计算行号，也不能填成数字/数组），只在该行区间内匹配；区间内找不到 old_start→old_end 或越界时，会改用整文件唯一匹配（全文件恰好 1 处才写入），并在结果里说明未找到与写入现状，全文件 0 处或多处则报错不写入；symbol 如 "Class › method"。old_start→old_end 在作用域内匹配到多处只跳过该处；作用域内找不到时会改用整文件唯一匹配（0 处或多处则跳过该处并列出真实内容），按报错核对后重发，别猜。同一批 edits 里某处失败只跳过该处，其余照常写入，失败项会在结果里单独列出，补发时只需发失败的那几处。同一个文件有多处改动时合并进一次 edits 数组（最多 32 处），不要拆成多次调用。删除整个符号：old_start 固定 "$delete symbol$" + 顶层 symbol，new_text 为空或不给（不能删整份文件，也不能用 range）。例：{"old_start":"const W =","old_end":"cv.width","new_text":"const W = 320"} 跨行例：{"old_start":"function renderSkins() {","old_end":"已清空路线 Lv","middle_regex":"route\\.map|skins","new_text":"function renderSkins() {\n  return []\n}"}（仅当需要约束两锚点间内容时才写 middle_regex，锚点本身不要写正则）。

## 结果格式

- 全部成功：`已写入 不必复查`（有回退/`middle_regex` 时附统计与明细）。
- 回退明细：`- 第 N 处修改的 <原因>，已改为整文件唯一匹配继续执行。实际写入后位于第 L 行。`
- `middle_regex` 明细：`- 第 N 处 middle_regex 匹配：<片段摘要>`（长片段只留头尾各 15 字符，换行显示为 `\n`）。
- 失败项：列出未写入编号、原因与下一步建议。有失败时退出码为 1，但已成功的修改仍会写盘。

## 安全与一致性

- 写入前校验台账：若文件 hash 与上次读取时不一致则拒绝（`--force` 可跳过）。
- 保留 BOM、CRLF/LF 换行风格与文件权限；临时文件 + rename 原子写入。
- 写入后使该文件台账记录失效；`--dry-run` 不写盘、不失效台账。
- 路径必须位于工作区内，且禁止访问 `.git` / `.svn` / `.hg` / `node_modules` / `.deep9999-skill`。
