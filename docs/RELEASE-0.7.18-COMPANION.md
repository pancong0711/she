# SHE companion 0.7.18（SHE App Shell）发布说明

> Release：`v0.7.18-companion.1`
> 日期：2026-11-27

## 存储与清理

- Companion 更新结束自动删除 `SHE_HOME/app/staging/` 中的下载包和临时解压目录。
- Core 更新结束自动清空 `SHE_HOME/core/staging/`。
- App/Core 版本目录只保留 `current` 与上一版回滚版本，自动删除更旧版本。
- update-pending 确认后删除，只保留一个 `last-update.json`。
- 修复旧版本目录和 staging 下载包长期累积的问题。
- 新增 `docs/STORAGE-AND-UNINSTALL.md`，完整说明：
  - 下载文件保存位置；
  - `SHE_HOME` 自定义安装；
  - 自动清理和保留策略；
  - 卸载、自启动与 Docker 残留清理。

## 兼容

- Core 保持 0.3.5；
- 不删除 config/state/workspaces/sandboxes/migrations；
- 不删除 Docker 自己管理的镜像和容器；
- 删除 `SHE_HOME` 前必须先停止 Companion/Core。
