# SHE dev release 0.8.14-dev.1 / core 0.4.11-dev.1

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-09
> Companion: `0.8.14-dev.1`
> Core: `0.4.11-dev.1`
> 状态：构建、验证与远端发布

## 本次变更

本版在 0.8.13-dev.1 / core 0.4.10-dev.1 基础上合入真正 Flat Team 与动态 Agent 管理，并保留 Qwen Code 0 runtime recipe。

### 会话路由

- 新增 ConversationRoute 持久化与审计事件；
- Connector 不再固定绑定某个 Agent，新增 `groupId`、`defaultAgentId`、`ownerActorId`；
- Gateway 普通消息优先使用 active ConversationRoute；
- 新增 Gateway 命令：
  - `/agent <agent-id>`
  - `/agent new <agent-id>`
- `/submit` 成功后回写 ConversationRoute；
- 新增 conversation route HTTP/client/CLI 能力。

### 动态 Coordinator

- Task 新增 `rootTaskId` / `coordinatorAgentId`，子任务继承任务树 coordinator；
- 新增 scoped TeamLeadGrant：grant、revoke、expiry、task/team/conversation scope；
- Team MCP 改为按当前任务 coordinator + active lead grant 授权；
- WorkerGroupRouter、AgentGroupService、Federation 移除永久全局 Secretary/Worker 角色依赖；
- PWA Teams 支持动态 Coordinator/Member 和 Coordinator 设置/撤销。

### Agent Work Queue

- 新增 per-Agent `AgentWorkScheduler`；
- 支持 Agent `concurrencyLimit`、`SHE_AGENT_DEFAULT_CONCURRENCY` 和 CPU 默认并发；
- 并发满时任务保持 `queued`，不会先 claim 再阻塞；
- SQLite active task 计数提供跨 Topic / 跨 control-plane 并发约束；
- 新增 `/v1/agents/:id/work`、`/v1/agents/:id/tasks` 与 `agent.work.*` 事件；
- PWA Agents 页面显示 running/queued 并可配置并发上限。

### 统一模型控制

- 统一 Agent 默认模型、AgentSession 覆盖模型和 AgentGroup 批量设置 API；
- Gateway 新增 `/model agent <agent-id> [provider/model]`；
- CLI 新增 `agent models`、`session model`，并让 `agent model` 走统一 API；
- PWA Agents/Chat/Teams 使用统一模型目录与控制接口。

### 兼容迁移

- 启动时把旧 TeamGroup Secretary 成员迁移为初始 TeamLeadGrant；
- 旧 Task 缺少 root/coordinator 时按任务树字段 fallback；
- 旧 Connector `agentId` 继续作为 `defaultAgentId` alias；
- 新增 Flat Team 兼容矩阵与回滚边界文档。

## 验证

```text
tsc -b                         ✓
PWA vue-tsc --noEmit           ✓
Vitest                         107 files / 541 tests ✓
core bundle smoke              ✓ control-plane + broker
released core contains /agent  ✓
```

## Release assets

```text
Build ID: 20261209215444
Release commit: b82acc5fcadf0639c77eed0929938e4ba5c6510d

she-core-0.4.11-dev.1.tar.gz
sha256: ae227071becac75f2a64383c600d090d18a2a2268d0868c8e16b5ec2898cc01f
bytes: 275529

she-companion-0.8.14-dev.1.tar.gz
sha256: 4b5d737ebab7cca478e904ae2fa3f23d3a879c466cd09b7c41e5c387d1fa428f
bytes: 944309

she-launcher.mjs
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
bytes: 34777
```

## 安装

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## Known limits

- 真实飞书/钉钉多 Agent 连续切换仍待真机验收；
- 真实 OpenCode/Qwen/dsh/Qoder runtime 的动态 coordinator 与并发调度仍待部署环境验收；
- 多 control-plane 的 work view 事件仍是进程内视图，统一 Task 状态以 SQLite repository 为准。
