# 需求：Task target、来源与 Lane 并发基础

> 日期：2026-11-30
> 状态：首版已实现
> 关联：`docs/TOPIC-CENTRIC-MANAGEMENT-MODEL.md`

## 1. 目标

Task 需要明确“由哪个 agent/session/sandbox 执行、来自哪里”，并为后续 lane 并发打基础。

## 2. Task 新增字段

```ts
agentId?: string
scheduleId?: string
parentTaskId?: string
laneKey?: string
sessionMode?: 'new' | 'reuse' | 'resume'
```

现有字段：

```ts
agentSessionId: string | null   // 暂时兼容；后续指向 AgentSession.id
sandboxName: string | null
```

## 3. Lane 语义

- TaskService 在提交时按 Topic 策略推导 laneKey；
- `serial` → `topic:<id>`；
- `per-agent` → `topic:<id>:agent:<agentId>`；
- `per-session` → `session:<agentSessionId>`；
- `parallel` → `task:<taskId>`；
- 同一 lane 串行，不同 lane 可并行；
- 无论策略如何，同一 `agentSessionId` 不允许并发 prompt；
- worker 通过多个 claim loop 提供实际并行度，TopicQueue 负责跨 loop/lane 的互斥。

## 4. 验收

- [x] 旧 Task 无新字段可读；
- [x] 新 Task 可写 target 字段；
- [x] SQLite/InMemory 测试覆盖；
- [x] serial/per-agent/per-session/parallel lane 与同 session 硬屏障测试；
- [x] worker 并发 loop 测试；
- [x] 现有 TopicQueue/TaskRunner 行为不回归。
