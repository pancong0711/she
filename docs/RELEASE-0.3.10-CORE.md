# SHE core 0.3.10 发布说明

> Release：`v0.3.10-core.1`
> 日期：2026-11-30

## Sandbox Agent routing / Task target / Session

- 新增运行时 Agent Registry：
  - 宿主 `host:opencode-default`；
  - sandbox `sandbox:<name>:<kind>`；
  - 通过 broker sandbox agentRuntime 与 health 动态发现。
- 新增 `GET /v1/agent-registry`。
- 新增 `POST /v1/tasks`，持久化 task 的 agentId、agentSessionId、sandboxName、sessionMode。
- 新增 `GET /v1/sessions?topicId=&agentId=&conversationKey=`。
- TaskRunner 支持 per-task runtime resolver：
  - host adapter 使用宿主 workspace；
  - sandbox adapter 使用 loopback endpoint 和容器内 `/workspace`。
- AgentSession 首版真正接入执行：
  - 首次任务创建 SHE session 与 adapter session；
  - 保存 `externalSessionId`；
  - 后续 reuse/resume 调用 adapter.resumeSession；
  - 同一 session 状态 busy/idle/failed；
  - 不删除历史 session/task。
- 生产 ID 生成改为时间有序 + 随机熵，修复 core 重启后重新从 1 计数导致 task/session id 碰撞的问题。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 47 files / 170 tests
core bundle build              ✓
```

真实 sandbox 闭环已推进到 OpenCode prompt；实际模型调用需要用户在 sandbox 内配置可用的 provider/auth。
