# SHE companion 0.7.30（SHE App Shell）发布说明

> Release：`v0.7.30-companion.1`
> 日期：2026-11-30

## 全局优化 Wave 1

- 导航改为分组，一级入口从 14 个平铺项收口为工作台/运行面/接入/运维；
- 新增 hash 深链：
  - `#/topics/:id`
  - `#/tasks/:id`
  - `#/schedules/:id`
- 支持浏览器前进/后退；
- 自动刷新改为页面感知：
  - 不再每 5 秒请求全部 14 个接口；
  - 页面隐藏时暂停；
  - Settings/Sandbox 默认配置编辑有 dirty 保护。
- Schedules 页面显示 run 对应 Task 当前状态，并可跳转 Task；
- 移动端导航改为分组双列布局；
- 抽出纯函数路由 helper 并增加测试。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 54 files / 206 tests
PWA production build           ✓
```
