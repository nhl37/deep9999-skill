# 内置解析器

解析骨架/符号由技能内置 Tree-sitter 完成，不要求 TypeScript 编译器，也不在工作区下载任何依赖。

## 内置资源

- runtime：`scripts/vendor/tree-sitter/tree-sitter.js` 与 `tree-sitter.wasm`
- 语法包：`scripts/vendor/tree-sitter/grammars/*.wasm`（24 个；21 个启用，YAML / Elm / QL 兜底保留）
- 入口：`scripts/lib/parser.mjs`

## 来源标注

- `骨架来源：tree-sitter`：文件扩展名命中内置语法包，符号来自语法树。
- `骨架来源：lightweight`：没有对应语法包时，仍用内置轻量解析兜底；可用 `--whole` 或 `--symbol '$file$[s,e]'` 读取正文。

## CLI 行为

`scan`、`read --outline`、`read --skeleton`、`read --symbol`、`patch --symbol` 与 `evidence --scope duplicates` 会按文件扩展名自动加载内置语法包。CLI 不再提供 `compiler` 子命令，也不读取 `DEEP9999_SKILL_TS_PATH` 或 `config.json` 的 `compiler.*` 配置。

## 覆盖语言

TypeScript / JavaScript、Python、Java、C / C++ / C#、Go、Rust、Kotlin、PHP、Ruby、Swift、Objective-C、HTML / CSS / JSON、Dart、TOML、ERB / EJS、SystemRDL。

YAML / YML、Elm、QL 的当前 wasm 与内置 runtime 不兼容，仍走轻量解析兜底。已移除的语言不再加载内置语法包。
