# 需求：Topic、ConversationBinding 与 AgentSession 基础模型

> 日期：2026-11-30
> 状态：待实现
> 关联：`docs/TOPIC-CENTRIC-MANAGEMENT-MODEL.md`

## 1. 目标

增加项目管理基础实体：

- Topic：项目容器；
- ConversationBinding：外部 conversation 到 Topic 的映射；
- AgentSession：agent 在 Topic 下的持久会话。

本切片只做存储与领域模型，不改变 PWA 现有行为。

## 2. Topic 字段

新增：

```ts
description?: string
defaultAgentId?: string
concurrencyPolicy?: 'serial' | 'per-agent' | 'per-session' | 'parallel'
tags?: readonly string[]
```

兼容：

- 旧 Topic 无这些字段时按 `undefined` 读取；
- 新建 Topic 可写这些字段；
- `conversationKey` 暂时保留为 legacy primary binding。

## 3. ConversationBinding

```ts
interface ConversationBinding {
  id: string
  topicId: string
  conversationKey: string
  channel: 'feishu' | 'pwa' | 'cli' | 'api' | string
  externalChatId?: string
  externalThreadId?: string
  displayName?: string
  active: boolean
  createdAt: number
  lastSeenAt: number
}
```

规则：

- 一个 active conversationKey 只能绑定一个 Topic；
- 一个 Topic 可以有多个 active/inactive bindings；
- 支持按 conversationKey 查找 active binding；
- 支持按 topicId 列出 bindings。

## 4. AgentSession

```ts
interface AgentSession {
  id: string
  topicId: string
  agentId: string
  adapterId: string
  sandboxName?: string
  workspaceKey: string
  externalSessionId?: string
  state: 'starting' | 'ready' | 'busy' | 'idle' | 'failed' | 'closed'
  lastTaskId?: string
  lastActivityAt?: number
  createdAt: number
  updatedAt: number
  metadata?: Readonly<Record<string, string>>
}
```

规则：

- Topic 可包含任意数量 sessions；
- `externalSessionId` 保存 OpenCode 等 adapter 的实际 session id；
- 查询：按 id、按 topic、按 agent、按 sandbox；
- closed session 保留历史。

## 5. 验收

- SQLite v3 自动迁移旧库；
- InMemory 与 SQLite 行为一致；
- 旧 tasks/topics 数据可读；
- 新 repository 有 CRUD/查询测试；
- 现有测试全部通过。
