# SHE companion 0.7.26（SHE App Shell）发布说明

> Release：`v0.7.26-companion.1`
> 日期：2026-11-30

## Agent Registry 管理

- Agents 页面 Agent 实例表新增：
  - 测健康；
  - 启用/禁用；
  - 重命名；
  - 显示不可用 detail。
- Server/Core 持久化用户的启用状态和显示名覆盖。
- Chat 只允许选择 enabled 且 health 可用的 Agent；禁用后会立即从默认选择中移除。
- CLI 新增：
  - `she agent health <id>`
  - `she agent enable <id>`
  - `she agent disable <id>`

## 说明

Agent Registry 使用 SQLite v4 持久化。旧数据库启动时自动迁移，无需手工操作。
sandbox 删除后，registry 记录会保留并显示 unavailable，不再静默生成可路由幽灵实例。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 48 files / 176 tests
PWA production build           ✓
```
