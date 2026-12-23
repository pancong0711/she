# Topic 降级 Phase 1.2：真实 Runtime 跨 Topic/无 Team Topic 审批闭环

> 日期：2026-12-23  
> 状态：已完成  
> 关联任务：`TP1.2`（`docs/TASKS.md` M12）  
> 上游设计：`docs/20261223-设计-共享目录与Topic降级协同迁移.md`  
> 测试：`apps/control-plane/tests/topic-team-runtime-e2e.spec.ts`

## 1. 目标

验证 Phase 1 的去 Topic 化不是只停留在 service 单测，而是在真实 runtime 协议栈上跑通：

```text
Coordinator（Topic A）
  └─ team_delegate_task
       └─ Worker（TeamGroup 无 Topic，子任务落 __unfiled__）
            └─ runtime permission-request
                 └─ ApprovalService 创建审批并路由 Coordinator
                      └─ 持久化 system.notice 唤醒 Coordinator
                           └─ Coordinator runtime 调用 team_decide_permission
                                └─ ApprovalService.resolveWithReply
                                     └─ Worker runtime 收到 interaction reply 并恢复完成
```

## 2. 测试覆盖

`topic-team-runtime-e2e.spec.ts` 使用以下真实组件，不使用纯 fake service 替代 runtime：

- `RuntimeSidecarServer` + `RuntimeHttpAdapter`：Coordinator 与 Worker 各自走真实 runtime HTTP/NDJSON 协议与 host-mediated tool 请求；
- `TaskWorker` + `TaskRunner`：真实 claim、执行 Worker 任务、处理 `permission-request`、任务状态迁移；
- `CommunicationDeliveryWorker`：把审批通知作为 `system.notice` 投递给 Coordinator 会话；
- `PermissionApprovalService` + `ApprovalService` + `ApprovalKernel`：创建、路由、授权、决定并回送 runtime；
- `TeamToolService`：`team_delegate_task` 与 `team_decide_permission` 真实工具路径；
- `TaskWaitService`：审批等待登记、控制路径唤醒；
- `TeamLeadGrantService` + `TeamSession metadata.teamGroupId`：Team Session 解析不依赖 Topic。

关键断言：

1. Coordinator 会话在 `Topic A`，`TeamGroup` 无 `topicId`；
2. 委派子任务没有父任务可继承 Topic，最终落到系统占位 `topic-system-unfiled`；
3. Worker 的 SHE Session 写入 `metadata.teamGroupId`；
4. Worker runtime 发出 `permission-request` 后，审批通知按 `createdByAgentSessionId`/Team Session 元数据唤醒 Coordinator，不查询 `task.topicId`；
5. Coordinator runtime 通过 `team_decide_permission` 批准后，Worker runtime 收到真实 interaction reply，并在原 prompt 内恢复完成；
6. Worker 最终 `succeeded`，审批记录为 `approved`，通知与 `task.report` 均投递到 Coordinator 会话。

## 3. 与 SharedFolder/share2x 线的边界

本次只修改 Topic 降级链路，不触碰：

- broker shared resource / share2x 绑定与挂载实现；
- `shared-workspace-service` 与 `team_shared_workspace` 工具行为；
- `team_send_file` 删除/迁移；
- sandbox 重建与文件交接目录约定。

协同接口保持为：

- Team 协作身份：`TeamGroup + TaskTree + AgentSession.metadata.teamGroupId`；
- 后续 Workspace 迁移：`Workspace.root` 可引用 SharedFolder/host workspace，但本测试不依赖 Workspace 字段；
- 文件路径/共享目录由 SharedFolder 线继续提供，Topic 不参与文件可见性判断。

## 4. 验证

```sh
pnpm exec vitest run apps/control-plane/tests/topic-team-runtime-e2e.spec.ts
pnpm typecheck
pnpm test
```

结果：定向 E2E 通过；全量验证见本轮 `docs/TASKS.md` 执行记录。
