# 实现：Connector 专属 Secretary Agent 绑定

> 兼容说明（2026-12-09）：本文记录固定 Connector→Secretary 的旧实现。当前主线已改为 Connector→Group→ConversationRoute→active Agent；旧 Secretary 通过迁移成为 initial TeamLeadGrant。见 `docs/CONVERSATION-ROUTING.md`、`docs/FLAT-TEAM-COMPATIBILITY.md`。

> 日期：2026-12-03
> 状态：第一版已实现，待真机验证
> 关联：`docs/20261203-需求-SHE-Connector与Secretary绑定模型.md`
> 目标模型：一个 Bot / Connector ↔ 一个专用 Secretary Agent

## 1. 本次落地内容

### 1.1 Connector Registry 增加 `agentId`

`ConnectorInstanceView` 增加：

```ts
readonly agentId?: string
```

字段在新配置中是必填语义，但协议保留 optional，以便旧 registry 文件可以加载并在 PWA 中显示为“未绑定”，随后迁移。

`connectors.json` 示例：

```json
{
  "schema": 1,
  "connectors": [
    {
      "id": "feishu-owner",
      "channel": "feishu",
      "label": "Owner Feishu Bot",
      "agentId": "sandbox:sbx-secretary-owner:dsh",
      "capabilities": ["text.inbound", "text.outbound", "card.outbound"],
      "enabled": true,
      "updatedAt": 1790000000000
    }
  ]
}
```

### 1.2 唯一绑定约束

Connector registry 解析层拒绝：

```text
同一个 agentId 被两个 Connector 绑定
```

错误示例：

```text
duplicate connector agentId binding: sandbox:sbx-secretary-owner:dsh
```

### 1.3 Gateway 消息 fail-closed

新增 `apps/control-plane/src/connector-routing.ts`：

```text
connectorId
  → registry.connectors[connectorId].agentId
  → 校验 Agent 已注册、enabled、角色为 secretary
  → 返回 agentId
```

异常行为：

- Connector 不存在：`not_found`
- Connector 禁用：`conflict`
- Connector 未绑定 Agent：`conflict`，返回用户可读提示
- Agent 不存在：`not_found`
- Agent 不可用：`conflict`
- Agent 不是 Secretary：`conflict`

对于带 `connectorId` 的入站消息：

- 不会回退到旧 SecretaryRoute；
- 不会回退到全局默认 Agent；
- 不会回退到宿主 OpenCode。

### 1.4 `/submit` 命令同样使用 Connector 绑定

`SheCommandService` 增加 `resolveCommandRoute`。带 `connectorId` 的 `/submit` 会把 Connector 绑定的 `agentId` 写入 Task。

### 1.5 Agent 绑定创建时固定

- PWA 中已保存 Connector 的 Secretary Agent 选择框变为只读；
- 后端普通 Registry 更新若试图改变已有 `agentId`，返回 `conflict`；
- 旧 Connector 没有 `agentId` 时允许一次性补绑；
- 需要切换 Agent 时必须走后续独立迁移流程，本期未实现。

### 1.6 Connector 保存时校验

`PUT /v1/connectors` 更新前会检查：

- 每个 Connector 都配置了 `agentId`；
- Agent 已注册；
- Agent enabled；
- Agent 角色为 secretary（legacy `undefined` 暂时兼容）。

校验失败返回 400/404/409，不会写入新 Registry。

### 1.7 PWA Gateway 页面

Connector 表单新增必选项：

```text
Secretary Agent
```

行为：

- 只显示已注册、enabled、健康的 Secretary Agent；
- 已被其他 Connector 绑定的 Agent 显示为不可选；
- Connector 卡片显示 `agent bound` 或 `agent missing`；
- 未绑定 Agent 时：
  - Registry 不能保存；
  - 保存并启动被阻止；
  - 重新启动被阻止；
- 原 SecretaryRoute 区域标记为“旧版兼容”，Connector 有 `agentId` 时不会覆盖绑定。

## 2. 错误提示

运行期无 Agent 绑定时，SHE 返回：

```text
connector feishu-owner is not bound to a Secretary Agent. 请在 SHE Gateway 中为这个飞书机器人绑定一个 sandbox Agent 后再发送消息。
```

feishu4dsh 侧需要把该错误渲染回原飞书会话，而不是静默失败。

## 3. 测试

已通过：

```text
tsc -b                  ✓
vue-tsc --noEmit        ✓
Vitest 80 files / 383 tests ✓
```

新增测试覆盖：

- Connector agentId 持久化；
- 同一 Agent 不能绑定多个 Connector；
- Connector Agent 路由成功解析；
- 未绑定/禁用/未知/不可用/非 Secretary Agent 均 fail-closed；
- `/submit` 命令写入 Connector 绑定的 agentId。

## 4. Secretary / Worker 边界

本实现只把 Connector 绑定到 Secretary Agent，不把 Worker 暴露给 Connector。

目标架构仍是：

```text
用户 ↔ Bot ↔ Connector ↔ SHE ↔ Secretary Agent
                                      ↓
                                  Worker Agent(s)
```

后续需要继续实现：

- Secretary 保持在线、可对话、不被长任务阻塞；
- Secretary 负责任务拆解与 Worker 分配；
- Worker 在独立 sandbox/workspace 中执行；
- Worker 报告回到 Secretary 会话；
- 用户不直接接触 Worker。

## 5. 尚需完成

- [ ] feishu4dsh 渲染 `connector_agent_unbound`/`connector_agent_unavailable` 用户提示；
- [ ] 真机验证：一个 Bot ↔ 一个用户 ↔ 一个 Agent；
- [ ] 真机验证：多 Bot 场景下每个 Bot 使用不同 Agent；
- [ ] 旧 registry 无 `agentId` 的迁移提示与一次性绑定流程；
- [ ] 删除/禁用 Agent 后 Connector 状态卡片显示不可用；
- [ ] 真机确认 Agent prompt / sandbox 环境没有飞书用户身份和 App Secret。

## 6. 当前边界

- 一 Bot 一 Agent 解决的是不同 Bot 共用同一 Agent 的交叉污染；
- 一个 Bot 的 allowlist 如果配多个用户，这些用户仍共享同一个 Agent/workspace；
- 推荐用法仍是一个 Bot ↔ 一个用户 ↔ 一个 Agent；
- 多用户共享同一 Bot 的隔离能力不在本次实现内。
