# Topic 降级 Phase 3.3 收尾：Proposal 独立 PWA 页面

> 日期：2026-12-23
> 状态：完成
> 范围：TaskProposal 独立列表/详情页面，主筛选为 Workspace / Team，Topic 仅作可选标签
> 关联：`docs/20261223-Topic降级-Phase3.3-Transcript事件权限UI与CLI去Topic.md`、`docs/TASKS.md`

## 1. 实现

- 新增 `apps/pwa/src/pages/ProposalsPage.vue`：
  - 主筛选：Workspace、Team；状态筛选与关键词搜索；
  - 列表行展示 Proposal ID、标题、生命周期状态、风险、Workspace/Team/Topic 标签、Plan 版本与审批状态；
  - 详情展示 Motivation、Goal/Scope、验收标准、Plan、TaskTree draft、审批状态与 WorkTask materialization（状态、尝试次数、WorkTask IDs、lastError）；
  - 物化失败/待处理且审批已通过时可调用 `retryProposalMaterialization()` 重试；
  - 可跳转 WorkTask 结果页与 Approvals 页。
- 导航注册：
  - `apps/pwa/src/navigation.ts` 增加 `proposals` 页签（协作分组）；
  - `apps/pwa/src/App.vue` 以 lazy async component 接入；
  - `apps/pwa/src/api.ts` 导出 `ProposalListItemView` / `ProposalLifecycleStatusView`。
- Topic 边界：
  - 页面不要求用户先选 Topic；Workspace/Team 是主筛选；
  - `topicId` 仅在 API 中作为兼容可选过滤，不在 UI 作为必选范围。

## 2. 验证

- `pnpm --filter @she/pwa typecheck`
- `pnpm exec vitest run apps/pwa/tests`（含 navigation 页签断言）
- `pnpm pwa:build`
