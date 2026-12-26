# 项目结构与取证

`structure`（别名 `get_project_structure`）和 `evidence` 对应桌面端同名工具，但运行在技能 CLI 内，受相同的过滤与权限约束。

## structure / get_project_structure

```bash
node scripts/cli.mjs structure [--path src] [--depth 2] [--offset 0] [--limit 400]
node scripts/cli.mjs get_project_structure --path desktop/src/main --depth 1
```

- 输出格式与桌面端 `get_project_structure` 一致：`./` 开头、两空格缩进、目录在前文件在后；超 `depth` 的目录折叠成 `目录名/ (N 个文件：子项预览…)`。
- 默认 `depth=2`、`offset=0`、`limit=400`（上限 1000）；`--depth 0` 表示不限层级（大项目慎用）。
- 路径只限当前工作区，不支持桌面端的 `@其它项目名`；没有业务摘要/标签，只有文件树。
- 文件树来自技能过滤器（`.deep9999-skill/filters.json`），与 `scan` 一致。

## evidence

```bash
node scripts/cli.mjs evidence [--scope runtime,artifacts,duplicates,files] [--symbol name] [--paths a,b] [--contains k1,k2] [--runtime-file <path>]
```

- 默认只做 `runtime` + `artifacts`；传 `paths` 自动附带 `files`；传 `symbol` 自动做 `duplicates`。
- `runtime`：读取桌面宿主写入的 `runtime-evidence.json`（Linux `~/.config/deep9999-desktop/`、macOS `~/Library/Application Support/deep9999-desktop/`、Windows `%APPDATA%/deep9999-desktop/`），也可用 `--runtime-file` 或 `DEEP9999_RUNTIME_EVIDENCE` 指定。
- `artifacts`：浅层探测常见构建产物目录（`out/`、`dist/`、`build/`、`release/`、`desktop/out`、`desktop/resources/builtin-plugins` 等），带 `build-meta.json` 时输出版本；`--contains` 先查产物正文，再查 `build-meta.strings`。
- `files`：工作区内相对路径的 sha256 前 8 位、mtime、size；越界路径会被拒绝。
- `duplicates`：用技能内置 Tree-sitter 索引扫描过滤后的源码文件（最多 4000 个、单文件 1.5MB）；覆盖内置语法包支持的语言，输出标注 `（内置 tree-sitter 索引）`。

- 缺失证据一律写 `unavailable` 并汇总到 `[EV-missing]`，不能当作“没问题”。

## CodeBuddy / WorkBuddy 限制

- 技能命令不是宿主注册工具，模型通过 Bash 执行 `node <skill>/scripts/cli.mjs ...`；宿主没有子命令数量上限。
- Bash 权限/沙箱可能禁止读取工作区外文件（例如桌面端的 `runtime-evidence.json`）；被拒绝时 `evidence` 返回 `unavailable` 并给出原因，可用 `--runtime-file` 指向可读副本。
- 单次 stdout 过大可能被宿主截断：`structure` 用 `--path` / `--depth` / `--offset` / `--limit` 分页；`scan` 用 `--max-lines` / `--max-tokens`。
- 所有命令说明都写在 `SKILL.md` 里，随技能加载占用提示词；新增命令只增加少量文本，不影响执行次数。
