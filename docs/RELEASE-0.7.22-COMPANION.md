# SHE companion 0.7.22（SHE App Shell）发布说明

> Release：`v0.7.22-companion.1`
> 日期：2026-11-30

## Update Center

- 将 App Shell、Core、PWA、launcher 的检查/更新操作集中到
  **Install & Doctor → 版本与更新**；
- Settings 只保留连接、生命周期、worker、sandbox、SHE_HOME、autostart；
- Packages 只保留清单和跳转；
- 增加 Update Center 的初步按钮与版本摘要。

## Sandbox 进度

- Sandbox 创建前通过 broker NDJSON 流显式检查/拉取镜像；
- PWA 展示拉取阶段、elapsed 秒数和最近 Docker 输出；
- 只有本地 fallback 镜像不会被 registry 重写；
- Agent recipe 创建后 Sandbox 卡片显示 installing/verified/failed 和验证尝试状态；
- Docker pull 不再使用 600 秒总截止；只有连续无输出才判定 stalled。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 45 files / 153 tests
```
