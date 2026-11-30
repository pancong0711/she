# 需求：Task target、来源与 Lane 并发基础

> 日期：2026-11-30
> 状态：待实现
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

- 未设置 laneKey 时，按 Topic serial 兼容；
- laneKey 后续由 topic.concurrencyPolicy 推导；
- 同一 lane 串行；
- 不同 lane 可并行；
- 这个切片只保存 laneKey，不改变 queue 行为。

## 4. 验收

- 旧 Task 无新字段可读；
- 新 Task 可写 target 字段；
- SQLite/InMemory 测试覆盖；
- 现有 TopicQueue/TaskRunner 行为不回归。
