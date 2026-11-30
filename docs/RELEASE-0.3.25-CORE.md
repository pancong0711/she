# SHE core 0.3.25 发布说明

> Release：`v0.3.25-core.1`
> 日期：2026-11-30

## Thinking intensity fix

- OpenCode adapter 现在将 `AgentModelRef.effort` 作为 `variant` 的 fallback：
  - `variant` 存在时优先使用 variant；
  - 只有 effort 时使用 effort；
  - 两者都进入 OpenCode session create 的 `model.variant`。
- 补充 adapter 回归测试，确保 selected thinking intensity 实际生效到新 session。
- 文档同步说明 Sandbox agent 模型/思考强度配置路径。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 55 files / 228 tests
core bundle build              ✓
```
