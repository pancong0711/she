# SHE core 0.3.14 发布说明

> Release：`v0.3.14-core.1`
> 日期：2026-11-30

## Agent diagnostics 与 sandbox model 修正

- 新增 `GET /v1/agents/:id/diagnostics`；
- 诊断检查 credential、enabled、endpoint、`/api/model`、selected model；
- 返回模型 provider/model/name/variants，不返回 secret；
- `@she/client` 新增 `agentDiagnostics()`；
- CLI 新增 `she agent diagnostics <id>`；
- sandbox Agent 使用自身 `/home/agent` 内 OpenCode 配置，不再继承宿主 model；
- TaskRunner 新增 `ignoreDefaultModel` 语义，防止 host model 串到 sandbox；
- 新增 `docs/SANDBOX-AGENT-CONFIG.md`。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 50 files / 182 tests
core bundle build              ✓
```
