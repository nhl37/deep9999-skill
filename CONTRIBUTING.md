# 贡献指南

感谢参与 D9Coder。

## 开发环境

- Node.js >= 18，无第三方运行时依赖
- `npm test` 运行全部测试（不发起真实付款、不访问线上服务）

## 项目结构

- `SKILL.md`：技能元信息与工作流约束（CodeBuddy / WorkBuddy 入口）
- `scripts/cli.mjs`：CLI 入口；`scripts/lib/` 为各子命令实现
- `scripts/vendor/`：内置 core 与 tree-sitter 资源；`tree-sitter/` 保留第三方原始许可
- `references/`：命令协议与排障文档
- `tests/`：Node 原生测试（`node --test`）

## 提交前检查

1. `npm test` 全部通过。
2. 新增或修改命令时同步更新 `SKILL.md`、`README.md` / `README.en.md` 与 `references/`。
3. 涉及锚点补丁协议时保持 `references/patch-protocol.md` 与诊断文案一致。
4. 不要提交 `.deep9999-skill/`、`dist/`、`node_modules/`、`.env*`、`*.key`、本机授权文件与个人数据。
5. 测试一律使用本地 mock，禁止访问线上授权/支付接口或污染真实数据。

## 提交与 PR

- 提交信息简洁描述改动目的，按影响范围拆分提交。
- PR 使用仓库模板，说明改动目的、影响范围与验证结果。
- CI 在 Node 18 / 20 / 22 上运行 `npm test`。

## 发布

SkillHub / SkillPay 打包与对外发布由维护者本人执行，不通过 PR 自动发布。
