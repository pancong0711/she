# SHE companion 0.7.28（SHE App Shell）发布说明

> Release：`v0.7.28-companion.1`
> 日期：2026-11-30

## Sandbox Agent 配置与诊断

- Agents 页面新增“诊断”面板：
  - credential reference 是否可读；
  - endpoint 是否可达；
  - models 数量和模型表；
  - enabled/health 检查；
  - sandbox 配置路径提示。
- 诊断不展示 password/API key/token 或文件内容。
- 新增 `docs/SANDBOX-AGENT-CONFIG.md`。
- sandbox agent 改用自身 OpenCode 配置，不再被宿主 model 覆盖。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 50 files / 182 tests
PWA production build           ✓
```
