# 安全说明

## 报告漏洞

请优先通过 GitHub 仓库的 Security Advisories 私下报告；如无法使用，可在 Issue 中说明「安全问题」并附最小复现，不要在公开 Issue 中贴出密钥、令牌或用户数据。

 maintainers 会在确认后协调修复与披露。

## 授权模型说明

- 本项目以 MIT 开源，客户端授权校验逻辑（含本地混淆密钥 `KEY_SEED`）属于可用性保护，**不是安全边界**；真正的授权校验由服务端签名完成。
- `scripts/lib/license-crypto.mjs` 中的 `https://www.deep9999.com/api/public/usage/count` 与 `scripts/lib/pay.mjs` 中的 beta 接口为线上服务地址，测试环境通过 `D9CODER_HOME` / `D9CODER_TEST_MODE` 强制隔离，只允许本地 mock。
- 请勿在仓库、Issue 或运行日志中提交 `~/.d9coder/` 下的身份、授权或订单文件，以及 `auxAi` API Key。

## 支持的版本

当前版本 `1.0.11` 接受安全修复；后续版本在此更新支持范围。
