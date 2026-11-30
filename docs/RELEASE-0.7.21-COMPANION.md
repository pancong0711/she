# SHE companion 0.7.21（SHE App Shell）发布说明

> Release：`v0.7.21-companion.1`
> 日期：2026-11-30

## Sandbox 表单语义澄清

- 明确区分：
  - Runtime 一级：Agent / 系统镜像；
  - 镜像预设；
  - 镜像源。
- `SHE Fallback Node 24（本地构建）` 标记为 `localOnly`：
  - 不经过 Docker Hub/registry mirror；
  - 不会把 `she-sandbox-node:24.04` 重写成
    `docker.m.daocloud.io/library/she-sandbox-node:24.04`；
  - PWA 选择该预设时禁用镜像源并显示本地镜像说明。
- 新增回归测试：local-only 镜像不会被镜像源重写。

配套 Core 保持 0.3.7。
