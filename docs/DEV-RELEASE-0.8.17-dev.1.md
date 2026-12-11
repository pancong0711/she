# SHE dev release 0.8.17-dev.1 / core 0.4.14-dev.1

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-11
> Companion: `0.8.17-dev.1`
> Core: `0.4.14-dev.1`
> 状态：审批/任务线 + Group 备份线全功能整合，已通过本地门禁，发布 dev 通道。

## 主题

首次将此前分属两条开发线的全部功能合并到同一 dev 基线：

- Approval / Task line；
- Group Baidu backup line；
- 最新 dev 的 Agent model、conversation route、Team lead grant、agent work scheduler 等功能。

## 集成内容

### Approval / Task

- Approval Kernel / Policy / SqliteApprovalStore；
- permission / task_execution 两类审批；
- Qwen structured permission events 与 reply loop；
- TaskProposal / WorkTask / ProposalTaskLink；
- planVersion / planDigest / subject fail-closed；
- WorkTask materialization、补偿 worker、execute API；
- Approval expiry worker；
- AgentRun persistence；
- ApprovalGrant / TaskExecutionGrant；
- signed connector actor HMAC；
- Gateway approval event / transcript / PWA Approvals；
- PWA Approval Grants / Run Grants / Results；
- Team approval MCP tools；
- WorkTask result auto writeback；
- approval routing extensions。

### Group Backup

- Baidu PCS/OAuth client；
- remote root restriction；
- AES-256-GCM encrypted snapshots；
- encrypted manifest / catalog / deduplicated objects；
- TeamGroup workspace resolver；
- control-plane API / CLI / PWA / Gateway / Leader tools；
- WorkerDataLease backupHold；
- user-approved restore to isolated staging；
- restore pathPrefix。

### 最新 dev 基线功能

- conversation routes；
- TeamLeadGrant；
- agent work scheduler / per-agent concurrency；
- model control；
- 其余 0.8.15 / 0.8.16 dev 既有功能。

## 合并审核修复

- 合并 schema migrations 为连续版本 20-23；
- 保留最新 dev 的 conversation route / team lead grant migrations；
- 新增 approval/task migrations 为 v22/v23；
- 协议 exports、Team tools、PWA nav/API、control-plane handlers 取并集；
- 保留 Qwen legacy session_update 兼容测试与 structured permission 测试；
- SQLite 测试同时覆盖 task tree/team lead grants 和 proposal/worktask/grant/agent run；
- 修复 test runner describe 嵌套和 restore pathPrefix。

## 验证

```text
tsc -b                          ✓
vitest run                      ✓ 159 files / 770 tests
apps/pwa vue-tsc                ✓
apps/pwa vite build             ✓
core bundle smoke               ✓
companion bundle verify         ✓
```

## Release assets

```text
Build ID: 20261211083500
Release commit: 4b98ddab978799853c9cae04dcf88609d9495c26

she-core-0.4.14-dev.1.tar.gz
sha256: 91ae90e6adbfe7a5fe6768ca0c69a56a8f66ef69bf5ff3c46c98f8180addb869
bytes: 340060

she-companion-0.8.17-dev.1.tar.gz
sha256: d8e381551d1b772e0b29d6517d45a23a8c4a314cbcaa71f994f47185ee371e9d
bytes: 965295

she-launcher.mjs
sha256: ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes: 36006
```

## 已知边界

- bundled feishu4dsh connector 仍为已审核的 `0.26.3`；feishu4dsh `0.27.0` 尚未发布为 GitHub Release，因此本 dev 不能自动绑定 0.27.0。
- 真实 Feishu App、真实百度账号断点续传/删除权限、真实 Docker 审批 E2E 仍需后续验证。
- 公共 packages `@she/protocol 0.1.3` / `@she/client 0.1.4` 仍是独立发布列车；本 dev core 已包含更新后的源码。
