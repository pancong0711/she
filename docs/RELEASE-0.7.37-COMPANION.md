# SHE companion 0.7.37（SHE App Shell）发布说明

> Release：`v0.7.37-companion.1`
> 日期：2026-11-30

## 页面与诊断

- 新增 `EventsPage.vue`：持久化事件过滤、payload JSON 查看、cursor 翻页。
- PackagesPage 保持模块化：
  - package catalog；
  - Docker 安装源；
  - sandbox default preferences。
- TasksPage 增加：
  - active lane summary；
  - task lease owner / expiry / TTL。
- AgentsPage 支持 `#/agents/:id` 深链。
- API 继续分域：
  - jobs；
  - updates；
  - gateway；
  - runtime；
  - events。
- App shell 仍保留 Settings/Sandboxes/Chat/Setup 待拆页面。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 55 files / 228 tests
PWA production build           ✓
```
