# SHE core 0.4.3 发布说明

> Release：`v0.4.3-core.1`
> 日期：2026-12-04
> 通道：stable

本版本修复 Core 0.4.2 现场升级后 model-proxy 与 DingTalk/DSH 模型链路的三个回归点。

## 502 host model proxy is unavailable

- Docker 的 Unix socket bind mount 绑定的是 socket inode；Core/control-plane 重启后会 unlink 旧 socket 并创建新 inode，但旧 sidecar 仍挂载已失效的旧 inode。
- sidecar 现在记录 host model-proxy socket 的 `dev:ino` 标签。
- broker 每 5 秒检查运行中的 model-proxy sandbox；发现 socket inode、sidecar 镜像或 Agent tunnel 漂移时自动重建 sidecar。
- `diagnostics`、`start`、`restart`、`repair`、`modelProxyHealth` 也会执行同一套漂移检测。
- 自动重建会写入 `sandbox.model_proxy_sidecar_recreated` 审计事件。

## Provider Route 修改不生效

- Model Access 保存或刷新 Provider Route 后，会同步已分配的单 route sandbox capability。
- 新 Base URL、`upstreamHeaders`、allowed models 会真正传给 broker rebind，不再复用旧 capability 的旧字段。
- `allowedModels: null` / `upstreamHeaders: null` 现在具有“显式清空”语义，避免切 provider 后残留旧配置。
- 多 route sandbox 仍由 Sandbox 转换/配置流程管理，不会被单 route 同步误改。

## OpenCode Go 缺少 x-opencode-session

- 旧 route metadata 在读取/保存时自动补一个稳定的、按 credential + Base URL 派生的 `x-opencode-session`。
- broker 现在拒绝无该请求头的 OpenCode Go route，避免把配置错误延迟到上游 400。
- Provider Route 保存后会自动把新请求头同步到已分配 capability。

## 发布产物

构建完成后填写：

```text
file:   she-core-0.4.3.tar.gz
bytes:  196597
sha256: 0efd8c1dfb3b80046521a8eab4b49546b98c7f3e8944f8b2c4549f34eae70b2c
```
