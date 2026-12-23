# 设计/规划：Team 共享目录、消息指针与 Sandbox 批量重建

> 日期：2026-12-23  
> 状态：SF1.1–SF1.9 / SF2.1 / BL1.1–BL1.3 / BL2.1 已实施；Workspace 路径整合、Team sync 可视化与显式写意图接线已落地；跨主机 fallback 实际接线待后续  
> 范围：Team 内文件协作、per-agent shared folder、消息指针、移除 `team_send_file`、与 Topic 的边界、一键重启/重建全部 sandbox  
> 关联：
> - `docs/20261222-设计-Team共享工作区与文件交接.md`
> - `docs/20261215-任务-Team工具分级与Worker-Coordinator协作.md`
> - `docs/20261221-评估-SHE-Token消耗与提示词注入.md`
> - `docs/WORKSPACES.md`
> - `docs/SANDBOX-LIFECYCLE.md`
> - `docs/SANDBOX-CONTAINER-RECREATE.md`

## 0. 结论先行

1. **Team 内不再用 `team_send_file` 传文件。** 文件已经写好，只需要放到双方可见的共享目录；消息只传路径。
2. **每个 Agent 配备一个稳定 shared folder**（broker 管理的共享资源，不是私有 `/outbox`）：owner Agent rw，指定 Agent / 同 Team 成员 ro。
3. **`team_send_message` 保留**，职责收敛为通知和指针：告诉对方看哪个路径、做什么、结果写到哪里。
4. **文件树承载任务上下文**：任务入口文档 `brief.md` 可以继续引用更细的输入、规范、历史文档，形成可递归导航的文件树。
5. **`/outbox`、`/inbox` 保留为边界目录**：私有产出、用户附件、artifact 导出和跨边界 fallback；不再作为 Team 内 Agent 文件交接主路径。
6. **`team_send_file` 从 Team MCP 工具面删除**，降低工具 schema 和模型选择负担；broker 内部 transfer/export 能力保留给跨主机/federation/用户 artifact fallback。
7. **新增“一键重启/重建全部 sandbox”**：用于刷新 team tools、model-proxy capability/credential、Agent 镜像/配置和 shared mount 绑定；默认安全跳过忙碌 Agent。

## 1. 已确认决策

| 主题 | 结论 |
|---|---|
| Team 内文件交接 | shared folder + 短消息路径引用；不做 outbox→inbox 拷贝 |
| 共享目录形态 | 每个 Agent 一个稳定 shared folder；owner rw，指定 Agent/Team ro |
| 共享区分类 | 方案 A：不新增 `kind`/`teamGroupId` 字段；用稳定资源 ID 约定 + 现有 owner/bindings |
| 消息 | `team_send_message` 只传 taskId、状态、路径和一句话；细节放文档 |
| `team_send_file` | 直接从 Team MCP 工具面删除；broker transfer/export 保留为内部 fallback |
| `/outbox` | Agent 私有可写区：草稿、用户 artifact 导出源、fallback 发送源；不是共享区 |
| `/inbox` | 控制面/用户入站只读 staging：附件、任务附件、fallback；不用于 Team 内 A2A 主路径 |
| Worker 结果 | 写自己的 shared folder（如 `tasks/<taskId>/result.md`）；Coordinator 直接 ro 读取 |
| git | Coordinator 在共享目录准备 bare repo/bundle；Worker clone 到自己的 `/outbox` 后再建分支/worktree |
| 跨 Team | 同 broker/host 优先 shared folder ro 绑定；跨主机/federation 才 fallback transfer |
| 批量运维 | 新增“重启全部/重建全部 sandbox”，用于刷新 team tools、credential、镜像与挂载 |
| 后置项 | plan 审批、Advisor、成本账本、任务黑板、digest、跨 Worker worktree 编排 |

## 2. 目标与非目标

### 2.1 目标

1. 把 Team 内文件协作简化为“**文件放对位置 + 消息给路径**”，不再重复拷贝。
2. 让不同 sandbox-agent 通过一个稳定的共享文件树协作，而不是依赖越来越长的消息和会话历史。
3. 删除 `team_send_file`，收缩 Agent 工具面，降低无效 token 和误选。
4. 提供一键批量重启/重建全部 sandbox 的运维能力，解决升级后旧 sandbox 不刷新 team tools/credential/镜像的问题。
5. 保持 `/outbox`、`/inbox` 对用户附件和 artifact 导出的边界能力不回归。

### 2.2 非目标

- 不实现 plan 审批、Advisor/consult、模型档位或角色模型策略；
- 不实现任务黑板、digest、成本账本或运行时预算；
- 不实现跨主机共享文件系统或跨主机实时同步；
- 不实现 shared folder 内 per-file ACL；可见性仍以挂载 binding 为边界；
- 不在本文档内重做 Topic 模型；只定义与 Topic 的边界，后续与 Topic 文档整合；
- 不实现多 Worker worktree/branch 自动编排与自动合并。

## 3. 现状与问题

### 3.1 现有目录与工具

- `/outbox`：每个 sandbox 私有持久可写目录；`task_publish_artifact` 从这里导出用户 artifact，`team_send_file` 从这里取文件。
- `/inbox`：每个 sandbox 只读 staging；放用户上传附件、任务附件，以及 `team_send_file` 复制过来的文件。
- `/shared/<resourceId>`：broker 管理的共享目录，按 binding 挂载，支持 `ro` / `rw`；同一资源最多一个 rw；设置了 `ownerAgentId` 时只有 owner 能 rw。
- `team_send_message`：通过控制面 Communication Log 直接发消息，支持文本和 `sharedWorkspaces` 路径引用，不传文件字节。
- `team_send_file`：从发送方 `/outbox` 取文件，默认由 broker 复制到接收方 `/inbox`；带 `sharedWorkspaceId` 时发布到共享区（要求发送方 rw）。
- `team_shared_workspace`：Team MCP 里只有 `list / grant / revoke`，不能创建共享资源；创建仍走 PWA/控制面 API。

### 3.2 为什么 Team 内 `team_send_file` 是冗余的

- 同一 Team、同一 broker 的 Docker sandbox 已经可以挂载同一个 shared folder；
- 文件已经存在于磁盘上，再复制到对方 `/inbox` 会产生重复副本、重复 transfer 记录、重复通知；
- 目录/多文件/代码仓库用 `team_send_file` 只能逐个文件传，模型还要做打包/解包；
- `team_send_file` 占用 Worker/Coordinator 的工具 schema，增加误选和协作步骤；
- 复制到 `/inbox` 后，接收方往往还要再复制到自己的可写区才能修改。

因此 Team 内应该直接删除这个工具；只有跨主机、federation、非 Docker host runtime 等无法共享挂载的场景，才需要 broker 内部 fallback。

### 3.3 当前 shared resource 的能力与限制

已有能力：

- broker 管理的宿主共享根，固定挂载到 `/shared/<resourceId>`；
- 每个资源支持 `ownerAgentId`、可选 `expiresAt` TTL；
- 每个 binding 独立 `ro` / `rw`；
- 同一资源最多一个 rw；
- 路径 realpath、symlink 逃逸和文件写入校验已有。

当前限制：

- 没有“每个 Agent 自动一个 shared folder”的编排；
- 没有组绑定；要“Team 所有其他成员 ro”需要控制面逐个 Agent 绑定；
- 挂载变更不能热插拔，需要停止/重建 sandbox（rebind）；
- 每个 sandbox 最多 16 个 shared mount；
- 没有 `kind`/`teamGroupId` 分类字段（按方案 A 不新增）；
- 直接读 shared folder 不会产生逐文件读取审计，只有挂载关系审计。

### 3.4 批量刷新缺口

现有单 sandbox 动作：

- `start` / `stop` / `restart`；
- `recreate`：只允许 stopped sandbox，用当前镜像重建容器，保留 home/cache/inbox/outbox/workspace/capability/credential 分配；
- PWA 目前只能逐个 sandbox 操作。

问题：

- Core 升级、Team 工具面变化、Agent 镜像重建、model-proxy credential/route 更新、shared mount 策略变化后，旧 sandbox 不会自动全部刷新；
- 用户需要逐个 stop/recreate/start，操作成本高；
- 缺少统一的忙碌检查、批量锁、结果汇总和审计。

## 4. 目标模型：消息指针 + 文件树

### 4.1 每个 Agent 一个稳定 shared folder

- 每个 sandbox Agent 对应一个 broker shared resource，作为它的“共享产出区”；
- 资源 ID 使用稳定约定 `agent-<sha256(agentId) 前 16 位 hex>-shared`（满足 `[a-z0-9][a-z0-9._-]{0,63}`）；
- ownerAgentId = 该 Agent；自己的 sandbox 以 rw 挂载到 `/shared/<resourceId>`；
- 同 Team 其他成员（或指定 Agent）以 ro 挂载；
- 该资源与 Agent 生命周期绑定：Agent 创建时自动创建/复用，销毁时按策略保留或清理；
- 因为每个 Agent 只 rw 自己的 folder，**Coordinator 切换不需要变更任何 rw 挂载**；每个 Agent 永远写自己的目录，读别人的目录是 ro。

### 4.2 目录树约定

```text
/shared/<agentSharedId>/
  tasks/<taskId>/
    brief.md          # 任务入口：目标、约束、验收、输入路径、结果路径
    inputs/           # 已准备好的输入、代码基线、资料
    notes/            # 该 Agent 的调研结论、已尝试方案
    result.md         # 该 Agent 的最终反馈/执行说明/产出清单
    result/           # 可选：patch、bundle、日志等附件
  docs/               # 可选：长期文档、规范、参考资料
```

规则：

- 每个 Agent 只写自己的 shared folder；
- 其他 Agent 只读；
- `brief.md` 是任务入口文档，可以继续引用其他路径，形成树状/图状的任务上下文；
- 文件路径使用容器内绝对路径 `/shared/<agentSharedId>/...`，避免歧义；
- 不需要每个任务新建共享资源；任务只是 Agent folder 下的子目录。

### 4.3 消息格式：只做指针

`team_send_message` 保留，正文只放：

```text
task t-123
read /shared/<coordinatorSharedId>/tasks/t-123/brief.md
deliver /shared/<workerSharedId>/tasks/t-123/result.md
```

要求：

- 消息不贴大段需求、代码、日志或 base64；
- 需求细节、输入文件、验收标准写在 `brief.md` 及其引用文档中；
- Worker 完成后最终回复（即 `task.report` 摘要）只给状态和 `result.md` 路径；
- 进度/回执用 passive notice，不默认唤醒；只有需要决策、阻塞、验收才 wake；
- 终态只由 `task.report` 负责，不再额外用 `team_send_message` 重述。

### 4.4 权限与可见性

支持三种共享范围：

1. **指定 Agent ro**：只给某个 Agent 绑定 ro；
2. **同 Team 所有其他成员 ro**：控制面按 Team 成员展开为多个 per-agent binding；未来如需要可在宿主侧加组绑定展开，但不暴露给模型；
3. **跨 Team（同 broker/host）**：由控制面显式给目标 Team 的指定 Agent 绑定 ro。

约束：

- 可见性变化需要 rebind 目标 sandbox；忙碌 Agent 先 fail-closed，等空闲或走批量重建；
- 每个 sandbox 最多 16 个 shared mount；小团队可直接使用，Agent 数量较多时后续需要团队只读视图或 broker 介导视图；
- 路径可见性以挂载为准，不能靠 shared folder 内的文件权限做 per-agent 隔离；
- 直接读 shared folder 不产生逐文件读取审计；如果未来需要“谁读了什么”的强审计，再引入 broker 介导读取。

### 4.5 Worker 结果与 Coordinator 接手

- Worker 结果写在自己的 shared folder：`/shared/<workerSharedId>/tasks/<taskId>/result.md` 及 `result/`；
- Coordinator 已 ro 挂载 Worker 的 shared folder，可直接读取，不需要 `team_read_result({outboxPath})` 的宿主回读；
- Coordinator 根据 `result.md` 决定：读取指定产物、合并 patch/bundle、继续委派、或发布用户 artifact；
- 用户可见 artifact 仍走 Agent 私有 `/outbox` + `task_publish_artifact`；共享目录是 Agent 间数据面，不自动等于用户交付面。

### 4.6 git 约定

- Coordinator 在自己的 shared folder 准备基线：`inputs/repo.git`（bare repo）或 `inputs/repo.bundle`；
- Worker 需要改代码时，从共享目录 clone 到自己的 `/outbox/work/<repo>` 或 `/workspace`（只做一次）；
- clone 后 `.git` 在 Worker 自己的可写区，Worker 可以在其中建分支，也可以在 `/outbox` 内建 worktree；
- Worker 不直接对只读共享仓库执行 `git worktree add`，也不共享同一个 rw repo 给多个 Worker；
- 完成后导出 bundle/patch 到 `/shared/<workerSharedId>/tasks/<taskId>/result/`；
- 只读分析不需要 clone，直接读共享目录即可。

### 4.7 与 Topic 管理的边界

| 层 | 职责 |
|---|---|
| Shared tree | 持久任务上下文、需求文档、输入、产出 |
| Message | 通知、指针、需要对方行动的事件 |
| Task | 谁在做、状态、等待/验收、消息与路径的关联 |
| Topic / Session | 会话路由、principal 隔离、身份与权限边界、交互记录 |

Shared tree 可以承接目前放在 Topic 里的大量任务资料和文件传递职责，让 Topic 更轻；但路径可见性不能替代权限边界，Topic/Session 的会话路由与 principal 隔离仍有独立价值。Topic 侧的具体收敛在另一份 Topic 文档中整合。

## 5. 移除 `team_send_file`

### 5.1 删除范围

- 从 `SHE_TEAM_TOOL_NAMES`、`SHE_TEAM_TOOL_DEFINITIONS` 删除 `team_send_file`；
- 从 Coordinator / Worker Team 工具面删除；
- 从 Team prompt、工具描述和文档中删除“用 team_send_file 交接文件”的引导；
- 更新依赖 `team_send_file` 的测试与示例。

### 5.2 保留的内部能力

- broker 的 `transferOutboxFile`、`exportOutboxFile`、`publishOutboxFileToSharedResource` 保留；
- `task_publish_artifact` 保留，用于 Agent→用户 artifact 交付；
- 跨主机/federation/non-Docker runtime 需要传输文件时，由控制面内部调用 broker fallback，不作为 Team MCP 工具暴露给模型；
- 同 broker 跨 Team 优先 shared folder ro 绑定；无法挂载时才 fallback。

### 5.3 兼容与迁移

- 旧 prompt/文档中可能仍有 `team_send_file` 示例，需同步清理；
- 现有依赖 `team_send_file` 的自动化测试改为 shared folder + message pointer 路径；
- 如果有旧工作流必须临时使用，可通过控制面 fallback 完成，不重新暴露给模型。

## 6. 一键重启/重建全部 Sandbox

### 6.1 目标

在 Core 升级、Team 工具面变化、model-proxy credential/route 更新、Agent 镜像重建或 shared mount 策略变化后，用一个入口批量刷新全部或指定范围的 sandbox，而不是逐个操作。

### 6.2 restart 与 recreate 的语义

| 模式 | 行为 | 更新内容 | 保留内容 |
|---|---|---|---|
| 重启全部（restart） | 对运行中的 sandbox 执行 stop/start 或 restart；同时 reconcile model-proxy sidecar/capability | 进程重启、sidecar/capability/token 刷新 | 镜像/rootfs、容器 env、home/cache/inbox/outbox/workspace、凭据分配 |
| 重建全部（recreate） | stop → `broker.recreate`（当前镜像/spec，可选更新 `sharedMounts`）→ start | 容器 rootfs、镜像、env、shared mount、当前配置 | home/cache/inbox/outbox/workspace、capability、credential 分配、sandbox 名称 |

注意：

- `restart` 不会改变镜像和容器创建时注入的 env；
- `recreate` 会按当前 spec 重建 main container，但不自动重写 Agent 的持久化配置文件；
- 如果 credential/route 变化需要重写 Agent 配置，控制面应在批量操作前重新应用当前 model-proxy assignment，或把“重新应用当前 assignment”作为批量步骤的一部分；
- 两种模式都不删除 sandbox 数据，不做 purge/destroy。

### 6.3 安全规则

1. **权限**：仅本机 owner/admin（PWA local action / 控制面管理接口 / CLI）可触发。
2. **忙碌检查**：逐个 Agent 检查 active task、busy session、active turn、queued/waiting 任务。
3. **忙碌策略**：
   - 默认 `skip`：跳过忙碌 Agent，并在结果中列出原因；
   - `wait`：等待空闲后再执行（可选）；
   - `force`：显式二次确认后强制停止；不能静默中断任务。
4. **串行/并发**：默认串行，降低 Docker 和宿主资源抖动；可选有界并发。
5. **锁**：全局批量锁防止重复点击；每个 sandbox 复用已有生命周期互斥，避免与单 sandbox 操作并发。
6. **recreate 前置**：必须 stopped；执行 stop → recreate → start（若原来运行或 `startAfterRecreate=true`）。
7. **失败处理**：单个 sandbox 失败不中断整批；记录每项结果；recreate 失败依赖 broker 的 rename/rollback 恢复旧容器。
8. **审计**：批量开始/结束和每个 sandbox 的 restart/recreate 均写审计事件。

### 6.4 API / PWA

建议控制面接口（owner/local）：

```http
POST /v1/sandboxes/batch-lifecycle
content-type: application/json

{
  "mode": "restart",
  "scope": { "kind": "all" },
  "busyPolicy": "skip",
  "refreshSharedMounts": false,
  "startAfterRecreate": true
}
```

`scope` 可支持：

- `{ "kind": "all" }`
- `{ "kind": "team", "teamGroupId": "..." }`
- `{ "kind": "agents", "agentIds": [...] }`

`refreshSharedMounts=true` 时，recreate 前按当前 Team 成员关系重新计算每个 Agent 的 per-agent shared folder ro 绑定，并随 `sharedMounts` 一起重建；这同时用于把新增的 Team 共享目录绑定应用到已有 sandbox。

响应：

```ts
{
  batchId: string
  mode: 'restart' | 'recreate'
  results: Array<{
    sandboxName: string
    agentId?: string
    status: 'ok' | 'skipped' | 'failed'
    reason?: string
  }>
}
```

PWA：

- Sandboxes 页顶部工具栏增加“重启全部”“重建全部”；
- 弹窗确认范围、忙碌策略、是否同步更新 shared mounts；
- 显示进度与逐项结果；
- 单 sandbox 的 start/stop/restart/recreate 保持现有入口。

### 6.5 验收

- 全部运行中的 sandbox 可一键重启，结果逐项可见；
- 全部 sandbox 可一键 stop→recreate→start，数据/capability 保留；
- 忙碌 Agent 默认跳过；`force` 需要显式确认；
- 单个失败不影响其他 sandbox，失败项有明确原因；
- `refreshSharedMounts=true` 能应用新的 per-agent shared folder 绑定；
- 审计和 PWA 结果完整。

## 7. 实施任务拆分

### 7.1 Shared folder 与消息指针

| ID | 任务 | 依赖 | 验收 |
|---|---|---|---|
| SF1.1 | Per-agent shared folder 约定与自动准备：稳定资源 ID、owner=Agent、Agent 创建时自动创建/复用，并挂载到自己 sandbox 的 `/shared/<id>` rw | — | 新建 Agent 自动拥有自己的 shared folder；不新增 `kind` 字段；不改 shared resource schema |
| SF1.2 | Team 成员 ro 绑定编排：Agent 创建/加入/移出 Team 时，控制面为相关成员建立/撤销 ro 绑定；忙碌时 fail-closed 或标记待 rebind | SF1.1 | Team 成员可互相 ro 读；权限变化有明确处理；不静默失败 |
| SF1.3 | 目录树与消息约定：固化 `tasks/<taskId>/{brief.md,inputs/,notes/,result.md,result/}`；更新 Coordinator/Worker prompt；消息只传路径 | SF1.1 | 文档/prompt 一致；消息不携带大段正文；需求文档可递归引用路径 |
| SF1.4 | 删除 `team_send_file`：从协议工具清单、工具定义、工具面、prompt、测试中移除 | SF1.3 | Team MCP `tools/list` 不再包含 `team_send_file`；工具面 token 下降；无残留调用 |
| SF1.5 | Worker 结果写自己 shared folder，Coordinator 直接 ro 读取；删除 outbox 宿主回读方案 | SF1.2/SF1.3 | 不产生 Agent 间文件拷贝；Coordinator 能直接读 `result.md` 与产物 |
| SF1.6 | 跨 Team 同 broker 共享：控制面显式 ro 绑定 API/权限；跨主机/federation fallback 说明 | SF1.2 | 同 broker 跨 Team 可 ro 直读；跨主机有明确 fallback，不暴露 `team_send_file` 给模型 |
| SF2.1 | 测试：per-agent folder 创建、Team ro 绑定、消息指针、无拷贝、Worker 结果直读、权限/rebind/16 挂载上限负例、`team_send_file` 已移除 | SF1.1–SF1.6 | 单测/集成测试通过；权限负例通过 |

### 7.2 批量重启/重建

| ID | 任务 | 依赖 | 验收 |
|---|---|---|---|
| BL1.1 | 控制面批量生命周期服务/API：restart/recreate、scope、busyPolicy、全局锁、逐项结果、审计 | — | API 可用；忙碌 skip/wait/force 行为正确；失败不中断整批 |
| BL1.2 | 与 shared mount/model-proxy 集成：recreate 时可重算 `sharedMounts`；restart/recreate 刷新 model-proxy capability/sidecar；必要时重新应用当前 credential assignment | BL1.1/SF1.2 | 批量操作后 team tools/shared mount/credential 生效；数据与 capability 保留 |
| BL1.3 | PWA Sandboxes 页“重启全部/重建全部”入口：范围选择、确认、进度、结果列表 | BL1.1 | 可一键执行；忙碌与失败项清晰可见 |
| BL2.1 | 测试：restart/recreate 全量、stopped/running 状态、rollback、busy policy、sharedMounts 更新、审计 | BL1.1–BL1.3 | fake-Docker 测试通过；真实 Docker 冒烟通过 |

### 7.3 文档与整合

| ID | 任务 | 依赖 | 验收 |
|---|---|---|---|
| DOC1.1 | 更新 `docs/TASKS.md`、`WORKSPACES.md`、`SANDBOX-LIFECYCLE.md`、`AGENT-WORKER.md` 等；写 release note；为 Topic 文档整合留接口 | SF/BL 完成 | 文档与实现一致；无过期 `team_send_file` 说明 |

## 8. 验收标准

- [x] Team 内文件交接不产生 outbox→inbox 拷贝；文件放在 shared folder，消息只传路径。
- [x] 每个 Team Agent 自动拥有自己的 shared folder；owner rw，Team 成员 ro；Coordinator 切换不需要改 rw 挂载。
- [x] Worker 结果写自己的 shared folder，Coordinator 直接读取；不依赖宿主 outbox 回读工具。
- [x] `team_send_file` 从 Team MCP 工具面删除，工具 schema 和 prompt 同步清理。
- [x] `/outbox` 与 `/inbox` 继续支持用户附件与 artifact 导出，不回归。
- [x] 同 broker 跨 Team 可通过 shared folder ro 共享；跨主机/federation 的 fallback 合同已文档化（实际跨主机传输通道待后续）。
- [x] 一键重启全部/重建全部可用；忙碌 Agent 默认跳过；`force` 需显式确认；逐项结果与审计完整。
- [x] 批量重建可同步更新 per-agent shared folder 挂载，并刷新 team tools/credential/model-proxy。
- [x] `pnpm typecheck`、`pnpm test`、PWA build 通过。

## 9. 风险与待确认

1. **成员变更的 rebind 成本**：新成员加入时，已有成员需要新增对该成员 shared folder 的 ro 挂载，可能要停止/重建容器。是否接受“成员变更触发一次 rebind”，还是限制为只在 Team 创建时一次性建立？建议接受一次 rebind，并可复用批量重建能力。
2. **16 个 shared mount 上限**：每 Agent 一个 folder 时，团队规模较大可能撞上限。小团队先按此模型；大团队后续需要团队只读视图或 broker 介导视图。
3. **共享目录与 Topic 的最终边界**：本文档只给出分层建议，需与 Topic 设计文档合并确认；不要在两个文档里各自定义一套任务上下文模型。
4. **跨 Team 授权**：同 broker 跨 Team 的 ro 绑定由谁授权？建议只允许控制面 owner/admin 操作，Team MCP 不开放跨 Team grant。
5. **直接读取的审计粒度**：shared folder 直读没有逐文件读取审计，只有挂载关系审计；若合规要求逐文件审计，需要 broker 介导读取。
6. **删除 `team_send_file` 的兼容性**：旧 Agent prompt、测试、文档可能仍引用；需要一次清理，并保留 broker 内部 fallback 给跨主机场景。
7. **批量忙碌策略默认值**：建议默认 `skip`；`wait` 可选；`force` 必须显式确认，不能静默打断运行中任务。
8. **批量刷新 credential 的边界**：broker registry 持久保存当前 model-proxy assignment spec；start/restart 会重新核验 capability/token 并 reconcile sidecar，recreate 保留 home 内 Agent 配置与 assignment。`restart` 仍不重写 Agent 持久配置文件；若用户只改了外部配置而未通过 Model Access 重新应用 assignment，需要显式重新应用后再 restart/recreate，不能仅靠 restart 推断配置已刷新。

## 9.1 实施进展（2026-12-23）

已完成：

- `team_send_file` 已从 `SHE_TEAM_TOOL_NAMES`、`SHE_TEAM_TOOL_DEFINITIONS`、Worker/Coordinator 工具面、Qoder adapter、Team prompt 与 TeamToolService 移除；Coordinator 工具面 22→21，Worker 10→9；
- Team prompt 改为 personal shared folder + 路径指针约定；`/outbox` 仅保留用户 artifact/fallback；
- 新增 `AgentSharedFolderService`：确定性 per-agent shared folder id、owner=Agent、Team 成员 ro 展开、16 挂载上限 fail-closed、忙碌 skip + 审计事件；
- Team Agent 创建前准备 shared mounts；Agent 加入/移除 Team 时自动同步；新增 `POST /v1/shared-workspaces/team-sync` 供忙碌跳过后的重试；
- broker 共享资源 owner 校验与 mount view 兼容控制面 canonical Agent ID `sandbox:<name>:<kind>`（不新增 schema 字段）；
- 新增 `POST /v1/sandboxes/batch-lifecycle` 与 `SandboxBatchLifecycleService`：支持 restart/recreate、all/team/agents scope、busyPolicy skip/wait/force（force 必须 `confirmForce=true`）、全局批次锁、复用控制面 per-sandbox 锁、逐项失败隔离和 `sandbox.batch_lifecycle.{started,item,finished}` 审计事件；
- recreate 的 `refreshSharedMounts=true` 经 `AgentSharedFolderService.planAgentMounts` 重算 Agent 所有启用 Team 的 per-agent shared folder 挂载，并保留非个人与显式跨 Team 挂载；start/restart 通过 broker 的 capability/token/sidecar 核验路径刷新 model-proxy；
- 新增 `POST /v1/shared-workspaces/:id/share` owner/admin share2x 专用入口，PWA 个人共享目录卡片提供“共享（只读）”动作；同 broker 跨 Team 走 ro 直读；跨主机/federation 不挂载，由控制面内部保留 broker transfer/export fallback；
- PWA Sandboxes 页新增“重启全部/重建全部”入口、范围/策略/刷新挂载确认和逐项结果列表；
- 批量生命周期、路由、跨 Team/多 Team 挂载规划测试已补齐；
- Workspace 路径整合：`personalTaskRoot`/`personalTaskDir` 支持 `/shared/<agentSharedId>/projects/<workspaceId>/tasks/<taskId>/`，无 `workspaceId` 回退 `tasks/<taskId>/`；`main.ts` 将 `task.workspaceId` 注入 Team prompt 与文件交付提示，Flat MCP / Qoder 工具描述同步；
- PWA/Client 收尾：`syncTeamSharedFolders`、SharedWorkspacePanel Team 同步面板与逐 Agent 结果、personal 标记；`AgentGroupAuditEventView.pending` 投影在 Teams 审计页展示待重绑项；
- Workspace 写锁与 Team personal folder 的边界：Topic 线已在 `d5b5063` 落地 additive `workspaceWriteIntent`；SF 线已在 `team_delegate_task` 为 Worker 子任务默认写入 `personal-shared-folder`，并允许 Coordinator 通过受控枚举显式请求 `workspace-root`（根任务保持缺省/`workspace-root`），同时补充同 Workspace 下 Worker 子任务绕过根写锁的 TaskQueue 集成测试与枚举校验测试；详见 `docs/20261223-协同-TopicPhase3.1-共享目录路径与写锁对接.md` 与 `docs/20261223-协同-TopicPhase3.1-写意图实现答复.md`。

## 10. 后续候选（暂缓）

- plan 审批与人类编辑 plan；
- Advisor/consult 与模型档位；
- 任务黑板、digest、成本账本、运行时预算；
- 原生 team-scoped shared binding（替代控制面逐个展开）；
- 大团队只读视图 / broker 介导文件访问；
- 多 Worker worktree/branch 编排与自动合并；
- 跨主机 shared folder 同步；当前跨主机/federation 仅保留控制面内部 broker transfer/export fallback，不同步挂载；
- 大团队超过 16 个 shared mount 时的团队只读视图 / broker 介导访问；
- Workspace `root.kind='shared-folder'` 与 `/shared/<agentSharedId>/projects/<workspaceId>/tasks/<taskId>/` 路径整合（已完成，见 §9.1）。
