# SHE companion 0.7.35（SHE App Shell）发布说明

> Release：`v0.7.35-companion.1`
> 日期：2026-11-30

## 事务基础与文档

- Companion 使用 core 0.3.21：
  - SQLite UnitOfWork 基础实现；
  - repository 全面接入 executor；
  - transaction rollback / concurrency / nested context 测试。
- 更新架构、存储和 ADR 文档。
- PWA 与现有功能保持兼容。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 55 files / 221 tests
PWA production build           ✓
```
