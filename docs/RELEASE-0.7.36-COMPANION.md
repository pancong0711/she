# SHE companion 0.7.36（SHE App Shell）发布说明

> Release：`v0.7.36-companion.1`
> 日期：2026-11-30

## 模块与页面

- PWA API 继续分域：
  - jobs；
  - updates/release/home；
  - core/broker/http 保持独立。
- 新增 `PackagesPage.vue`：
  - 自加载 package catalog / platform / sandbox preferences；
  - Docker 安装源与 package 安装步骤；
  - Core 安装/bootstrap 动作通过事件交给应用壳；
  - sandbox 默认配置 dirty 保护。
- 抽出 `package-helpers.ts` 供 Packages 与 Install/Doctor 共享。
- Companion 使用 core 0.3.22 的事务/完整性/备份能力。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 55 files / 225 tests
PWA production build           ✓
```
