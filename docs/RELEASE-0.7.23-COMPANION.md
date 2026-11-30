# SHE companion 0.7.23（SHE App Shell）发布说明

> Release：`v0.7.23-companion.1`
> 日期：2026-11-30

## Topic / Session 管理

- Topics 页从只读视图升级为管理动作首版：
  - 新建独立 Topic；
  - 修改标题、workspace、描述、默认 agent、并发策略、标签；
  - pause / resume / archive；
  - 绑定/解绑 conversation；
  - 创建、恢复、关闭 AgentSession。
- 所有写操作经 control-plane `/v1` API，不在 PWA 修改 SQLite。
- companion CORS 允许 `PATCH`，跨域 PWA 可以更新 Topic 元数据。
- 操作后自动重新加载 Topic 详情和列表 counts。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 45 files / 160 tests
PWA production build           ✓
```
