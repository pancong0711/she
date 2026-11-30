# SHE companion 0.7.25（SHE App Shell）发布说明

> Release：`v0.7.25-companion.1`
> 日期：2026-11-30

## 多 Agent 调度与并发

- Settings 新增 worker concurrency：控制并行 claim loop 数量，默认 2；
- Sandboxes 卡片新增 agentRuntime endpoint/state 和“在 Chat 中使用该 Agent”；
- Chat 选择 sandbox agent 后会显示 health、sandbox、endpoint 和 sessionMode；
- 一个 sandbox 一个 agent 的建议继续在 README/Help/Sandboxes/Chat 明示。

## Lane 并发

- Topic `serial`、`per-agent`、`per-session`、`parallel` 策略接入 TopicQueue；
- 不同 AgentSession 可并行；
- 同一 AgentSession 永远不并发 prompt；
- 同一 per-agent lane 串行；
- worker 使用多个 claim loop 提供真实并行度。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 48 files / 174 tests
PWA production build           ✓
```
