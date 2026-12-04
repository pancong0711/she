# SHE companion 0.8.4（SHE App Shell）发布说明

> Release：`v0.8.4-companion.1`
> Core：`0.4.4`
> 日期：2026-12-04
> 通道：stable

本版本随 Core 0.4.4 发布，保持 0.8.3 的 Connector 与 Provider Route 修复。

## 重点

- model-proxy host socket 身份检测加入 `ctime`，避免 inode 立即复用导致 Core 重启后 sidecar 未被重建。
- connector 实际 `@she/client` 解析版本仍按 connector-local → hoisted 顺序检查；旧版本会显示需要重新安装。
- Provider Route 保存/刷新仍会自动同步已分配的单 route sandbox capability。
- OpenCode Go 缺失 `x-opencode-session` 时仍会自动修复并在 broker 侧校验。

## 发布产物

```text
file:   she-companion-0.8.4.tar.gz
bytes:  908405
sha256: c8d7a4e08ca5e2bcca8e016375e5d900b9472154d8c283087e591f1bd2d7ed64

file:   she-launcher.mjs
bytes:  34777
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
```
