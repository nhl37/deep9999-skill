# 环境排障工具 ops_probe

排查系统、进程、端口、网络连通、日志、本机文件/目录、应用数据目录和等待任务进度时，调用只读探测命令，不要用 shell 命令（`ps`/`pgrep`/`ls`/`find`/`grep`/`cat`/`tail`/`ss`/`curl`/`echo` 等）替代。所有只读诊断都用本工具。

```bash
node <技能目录>/scripts/cli.mjs ops_probe --action <action> [参数...]
node <技能目录>/scripts/cli.mjs ops_probe --args '{"action":"system"}'
```

## 动作说明

- `action="system"`：系统版本、内核/架构、主机名、运行时间、CPU/内存、根磁盘占用；无其他参数。
- `action="process"`：查进程。`pattern` 可选，按进程名/命令行子串（不区分大小写）过滤，多个用 `|` 分隔任一命中；`limit` 默认 20、最大 50。不传 `pattern` 时返回 CPU 占用最高的前 `limit` 条。
- `action="port"`：查监听端口。`port` 可选，只看该端口；不传返回全部监听端口。
- `action="http"`：并发探测 1~5 个 http/https 地址的状态码、重定向、响应耗时与下载速度；`urls` 传地址数组，单个地址也可用 `url`；`timeoutSec` 默认 8、最大 30。查看网页、GitHub API/releases、raw 文件等正文内容时传 `includeBody=true`（HTML/大文本可传 `bodyPattern` 正则只返回命中行，隐含 `includeBody`），返回响应体文本；`maxBytes` 默认 12000、最大 64000；`raw.githubusercontent.com` 直连原地址，不会自动改写为第三方镜像。不要用 curl/wget/python 抓取或解析网页与 API。
- `action="log"`：读取日志文件尾部。`path` 必填，支持 `~` 和相对当前项目根的路径；`lines` 默认 60、最大 300；`pattern` 可选，按子串过滤（不区分大小写）。
- `action="app"`：查看应用数据目录与最近的日志/状态文件（`.log`、`.jsonl`、`*-task.json`、`*-pending.json`），按修改时间倒序；检查应用安装任务或日志位置时先用它，不要猜测日志路径。
- `action="file"`：只读查看本机文件/目录，`path` 或 `paths` 必填（支持 `~`、相对当前项目根、`*`/`?`/`**` 通配；`paths` 一次传多个路径，最多 10 个）。
  - `mode="read"`：读文件行，`startLine`/`endLine` 或 `lines`（默认从第 1 行起 80 行，单次最多 200 行），返回带行号内容；只能匹配一个文件；
  - `mode="search"`：按正则搜索文件或目录，`pattern` 必填（JS 正则语法，多选一用 `a|b`，默认不区分大小写，`caseSensitive=true` 区分）；目录可传 `include`（glob，如 `*.py` 或 `src/**/*.ts`）、`depth`（默认 4、最大 6）、`contextLines`（0~3）、`limit`（默认 50、最大 200）；返回 `路径:行号:内容`，上下文行行号后为 `-`；
  - `mode="list"`：列目录条目，`depth` 默认 1、最大 4，返回类型/大小/时间；`sort="mtime"` 或 `"size"` 按修改时间/大小倒序，默认按名称；`limit` 默认 50、最大 300（超出时只显示前 `limit` 项并提示）；匹配多个文件时列出每个文件的大小与修改时间；
  - `mode="find"`：按文件名/相对路径 glob 查找（`include` 必填，如 `*audio_studio*`、`*.log`），`depth` 默认 4、最大 6，`limit` 默认 50、最大 200，结果按修改时间倒序；
  - 不传 `mode` 时自动判断：目录无 `pattern` 为 `list`、有 `pattern` 为 `search`；文件有 `pattern` 为 `search`、无 `pattern` 为 `read`；多个路径/通配匹配多个结果且无 `pattern` 时为 `list`。
- `action="wait"`：阻塞等待进程退出或文件进度变化，单次最长 180 秒（`waitSec` 默认 30）。二选一：
  - `pid`：等待该进程退出，返回已退出（及等待秒数）或仍在运行；
  - `path`：等待文件增长，返回初始/当前大小、增量、平均速度与最近 1 秒速度、是否仍在增长/已停滞、文件不存在；`untilBytes` 可选，文件达到该字节数时提前结束等待。
  - `logPath` 可选（配合 `lines`、`pattern`）：等待结束后附带该日志文件的尾部。

## 使用规则

1. 先判断缺哪类事实，把同类的都放进一次调用：多个镜像或 URL 用 `http` 一次传 `urls` 并发看连通性和下载速度，需要看响应正文（网页、GitHub API、releases、raw 文件、package.json 等）传 `includeBody=true`；本机文件检索/分段读/列目录/按名查找用 `file`（路径不确定用通配符或 `paths`）；进程、端口、日志、系统信息分别用 `process`、`port`、`log`、`system`；应用自身日志位置用 `app`。
2. 安装、下载、编译等长时间任务需要等待时调用 `action="wait"`（知道进程号用 `pid`，看下载/安装文件进度用 `path`，需要日志一并传 `logPath`）；等待超时后再依据返回状态决定继续 `wait` 还是查 `log`/`process`。
3. 查安装包、配置、脚本等本机文件内容时用 `action="file"`，只取需要的片段或命中行，不要一次拉整份大文件；日志用 `log`，不要用 `cat`/`tail`。
4. 本工具只读，不会安装、改配置或重启服务，只用于采集事实；只读排查也不需要先跑 shell 命令找文件或进程。
5. 返回可能已截断；减少返回量的办法：缩小 `path`/`include`、调小 `limit`（列表/搜索/查找默认 50）、日志用 `lines`+`pattern`、读文件用行区间，全局可用 `maxChars`（200~12000，默认 12000）限制单次结果字符数；回答只给关键行与结论，不要整段复读输出。
6. 返回路径不存在、命令不存在、权限不足或无匹配时，换一个 `action` 或直接告诉用户缺什么，不要重复同一个调用。

## 命令行示例

```bash
node <技能目录>/scripts/cli.mjs ops_probe --action system
node <技能目录>/scripts/cli.mjs ops_probe --action process --pattern "node|python" --limit 20
node <技能目录>/scripts/cli.mjs ops_probe --action port --port 3000
node <技能目录>/scripts/cli.mjs ops_probe --action http --urls "https://example.com,https://raw.githubusercontent.com/..." --includeBody
node <技能目录>/scripts/cli.mjs ops_probe --action file --path "src/*.json" --mode search --pattern "port"
node <技能目录>/scripts/cli.mjs ops_probe --action file --path package.json --mode read --startLine 1 --endLine 40
node <技能目录>/scripts/cli.mjs ops_probe --action log --path "~/.pm2/logs/app.log" --lines 100 --pattern error
node <技能目录>/scripts/cli.mjs ops_probe --action wait --pid 1234 --waitSec 30 --logPath app.log
node <技能目录>/scripts/cli.mjs ops_probe --args '{"action":"http","urls":["https://example.com"],"includeBody":true}'
```

`--urls` / `--paths` 可用逗号分隔、重复传参或 JSON 数组。`--args` 传完整 JSON 对象，命令行参数会覆盖其中的同名字段。
