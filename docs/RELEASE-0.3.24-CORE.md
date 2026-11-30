# SHE core 0.3.24 发布说明

> Release：`v0.3.24-core.1`
> 日期：2026-11-30

## Sandbox Agent 模型配置

- Agent Registry 支持 per-agent model override：
  - providerId；
  - modelId；
  - variant（thinking/reasoning 强度）；
  - effort。
- `PATCH /v1/agents/:id` 支持 `model` 设置和 `null` 清除。
- `AgentInstanceView` 返回当前 model。
- host 和 sandbox agent 均可使用 per-agent model override。
- sandbox 有覆盖时，新 AgentSession 使用该 model；没有覆盖时回退到 sandbox OpenCode 默认配置。
- `GET /v1/agents/:id/diagnostics` 对已选模型做可用性检查。
- SandboxView 新增 `workspaceMount`：
  - source；
  - readOnly；
  - authorizationId；
  - label。
- Broker view 可从 sandbox labels 回溯 workspace grant ID。

## CLI

```sh
she agent model <agent-id> --provider <provider> --model <model> [--variant high] [--effort high]
she agent model <agent-id> --clear
```

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 55 files / 228 tests
core bundle build              ✓
```
