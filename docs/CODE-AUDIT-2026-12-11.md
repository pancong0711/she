# SHE 全项目代码审核（2026-12-11）

> 审核基线：`integration/full-dev-0.8.17` + 审批/任务线与 Group Backup 全功能集成提交
> 范围：protocol/core/control/store-sqlite/approval/backup/baidu-pcs、
> control-plane/broker/companion/PWA、运行时 adapter、发布与安装脚本
> 结论：未发现明文生产凭据或高危命令注入路径；发现并修复 4 类审批/审计一致性问题。
> 剩余风险主要集中在真实环境 E2E、远程身份边界和少量幂等/并发收口。

## 1. 审核方法

- 以完整 dev 功能集为基线，不按单一功能分支做最终验收；
- 检查模块依赖方向、HTTP/UDS 鉴权、Body 上限、路径边界、子进程调用、secret 生命周期；
- 检查 Approval Kernel、ApprovalGrant、TaskExecutionGrant、WorkTask、AgentRun 的状态与审计语义；
- 检查 SQLite migration 连续性、备份加密/远端根路径/恢复路径安全；
- 运行 TypeScript、全部 Vitest、PWA typecheck/build，并构建发布 bundle。

## 2. 已修复问题

### HIGH：ApprovalGrant 自动选择忽略真正匹配的 Grant

旧逻辑把同一 Secretary/Team 的所有活跃 Grant 按 id 排序后只取第一个。
如果第一个 Grant 的工具/路径/风险范围不匹配，后续有效 Grant 永远不会被尝试。

修复：

- 逐个候选 Grant 执行完整 `ApprovalDecisionAuthorizer` 校验；
- 使用第一个真正覆盖当前 permission request 的 Grant；
- 显式 `grantId` 仍只校验指定 Grant，不静默回退到其他 Grant。

### HIGH：并发审批可能突破 ApprovalGrant `maxUses`

旧扣减基于调用方持有的旧 Grant 快照；并发请求可能同时看到 `usedCount=0`，
随后分别保存，导致实际使用次数超过上限。

修复：

- Grant 使用变更串行化；
- 扣减时重新读取持久化 Grant；
- 同时校验 revoked / expired / maxUses 后才写入。

### MEDIUM：审批解析失败仍消耗 Grant 次数

旧流程先扣次数再提交审批；审批过期、状态竞争或存储失败时会误扣。

修复：

- 先预留使用次数；
- 审批成功提交后保留；
- 审批未提交时按 approvalId 幂等释放；
- 已提交但后续投影/回复失败时不释放，避免伪造未使用。

### MEDIUM：AgentRun `outputMessageIds` 不是持久事件 ID

旧实现使用 adapter envelope 的临时 `eventId`，这些 ID 未写入 EventStore，
无法用于审计关联。

修复：

- `TaskRunner` 记录实际持久化的 `task.agent_event` ID；
- 测试验证 AgentRun 的输入/输出 ID 都能在 EventStore 中查到。

### MEDIUM：WorkTask execute 缺少默认幂等

重复或并发调用 `POST /v1/work-tasks/:id/execute` 可能创建多个 Agent Task。

修复：

- 新增 `WorkTaskExecutionService`；
- 首次执行默认使用 `work-task-execute:<workTaskId>:initial` 幂等键；
- `needs_attention` 重跑使用上一次 `executionTaskId` 派生新幂等键；
- 若当前关联 Agent Task 仍处于非终态，直接拒绝再次执行；
- 并发首次执行共享同一幂等键，由 TaskService 去重。

### MEDIUM：Group Restore 审批人身份仍依赖本地 header

旧实现通过 `x-she-backup-channel` / `x-she-actor-id` 推断审批人，
本地 socket 之外的请求可以伪造用户身份。

修复：

- Group Restore approve/reject 增加 `resolveRestoreActor` 回调；
- control-plane 复用 approval principal resolver 和 signed actor HMAC；
- 未配置身份、身份解析失败或非 user principal 时 fail closed；
- `@she/client` 的 approve/reject 支持可选 signed actor headers；
- 增加 HTTP 路由负例与签名用户身份正例测试。

### MEDIUM：Leader Grant 的网络范围可通过 shell 命令绕过

旧授权检查只把 `action.kind === network` 或显式 hosts 视为网络访问。
Leader 持有 `allowNetwork: false` 的 shell Grant 时，仍可能批准 `curl`、
`wget`、`ssh`、`git fetch` 等命令。

修复：

- 扫描整条 shell 命令的 token、URL 和 git 网络子命令，避免 `env nc` 等首 token 绕过；
- 命中时执行 `network_not_allowed` 检查；
- 增加 allowNetwork=false/true 的对照测试。

### LOW：Backup verify 将整个对象读入内存

旧 `verifyBackupSnapshot` 使用 `readFile` 计算 SHA-256，大文件会造成额外内存压力。

修复：

- 改为 `createReadStream` 流式计算 SHA-256；
- 不改变 manifest/object 验证语义。

### LOW：Connector env 路径在 Windows 与 symlink 边界不完整

- `isWithin` 使用 POSIX `/` 拼接，Windows 合法路径会被误判；
- envFile 绝对路径检查只接受 `/` 开头；
- 读取 env 时使用 `stat` 会跟随 symlink。

修复：

- 统一使用 `path.relative`/`path.isAbsolute` 判断；
- 读取前使用 `lstat` 并拒绝 symlink；
- 增加 symlink env 负例测试。

## 3. 结构与安全属性

| 属性 | 审核结果 |
|---|---|
| protocol 纯契约、core 不依赖 SQLite/Docker | ✓ |
| control 不直接依赖 Docker | ✓ |
| broker 是 Docker 控制入口 | ✓ |
| control-plane/broker 使用 0600 私有 UDS | ✓ |
| HTTP 请求体有大小上限 | ✓ |
| companion 本地 action + CORS origin 限制 | ✓ |
| connector secret 只存在 connector env 文件 | ✓ |
| model provider secret 不进入 sandbox | ✓ |
| Approval signed actor 使用 HMAC + timing-safe compare | ✓ |
| Group Restore approve/reject 要求显式 user principal | ✓ |
| WorkTask execute 默认幂等并阻止活跃执行重复提交 | ✓ |
| Baidu remote root 归一化和边界校验 | ✓ |
| Backup AES-256-GCM + manifest/object 校验 | ✓ |
| Restore 只写隔离 staging 且目标必须为空 | ✓ |
| 仓库内未发现明文生产 secret/私钥 | ✓ |

## 4. 剩余风险与建议

### MEDIUM：connector 必须使用脱敏后的 approval card view

`AnyApprovalView` 中保留原始 permission action 供审批域审计，但 connector 不应直接把
`payload.action.command/path` 渲染到 Feishu/DingTalk 卡片或日志。connector 侧必须使用
`permissionApprovalCardView()` / `redactSensitiveText()` 的展示字段，或执行等价脱敏。
这是跨仓库渲染边界，需在 feishu4dsh 回归中显式验证。

### LOW：静态 bearer token 使用普通字符串比较

UDS `0600` 已限制同用户访问；若未来增加 TCP/TLS，应改为 timing-safe 比较并校验 peer credential。

### LOW：真实环境 E2E 尚未持续进 CI

真实 Docker、Feishu App、百度网盘权限和审批卡片回调仍应作为 dev 验收项。

## 5. 验证

```text
tsc -b                  ✓
vitest run              ✓ 161 files / 784 tests
apps/pwa vue-tsc        ✓
apps/pwa vite build     ✓
core bundle smoke       ✓
companion bundle verify ✓
```
