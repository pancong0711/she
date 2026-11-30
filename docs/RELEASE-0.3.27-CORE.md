# SHE core 0.3.27 发布说明

> Release：`v0.3.27-core.1`
> 日期：2026-11-30

## Worker model effort

- Control plane 读取 `SHE_AGENT_MODEL_EFFORT`。
- Worker model 配置支持 `effort`，并传给 OpenCode adapter 作为 variant fallback。
- Companion worker settings 会把 effort 写入 core 启动环境：
  - `SHE_AGENT_MODEL_PROVIDER`
  - `SHE_AGENT_MODEL_ID`
  - `SHE_AGENT_MODEL_VARIANT`
  - `SHE_AGENT_MODEL_EFFORT`

## 兼容性

- `effort` 是可选字段；旧配置和旧环境变量继续有效。
- Agent Registry 的 per-agent model variant/effort 逻辑保持不变。
- 不新增 procotol 字段，不改变 wire protocol。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 55 files / 230 tests
core bundle build              ✓
```
