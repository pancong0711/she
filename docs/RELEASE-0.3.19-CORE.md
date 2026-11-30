# SHE core 0.3.19 发布说明

> Release：`v0.3.19-core.1`
> 日期：2026-11-30

## Control-plane route 模块化

- 新增：
  - `routes/types.ts`；
  - `routes/topics.ts`；
  - `routes/tasks.ts`；
  - `routes/agents.ts`；
  - `routes/schedules.ts`。
- `server.ts` 从约 1085 行降至约 679 行。
- Topic/Task/Agent/Schedule 的 URL 识别、query 解析、body 校验和 JSON envelope
  已从 server 单体迁出。
- 新增 route-boundary architecture test：route 模块不得引用 server composition root。

## 安全记录

- 新增 `docs/CREDENTIAL-OPERATIONS-LOG.md`，记录临时 GitHub deploy key 事件、权限边界、
  清理验证与后续强制授权规则。
- `SECURITY.md` 增加 GitHub 凭据/access-control 操作必须事前获得明确授权的规则。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 55 files / 216 tests
core bundle build              ✓
```
