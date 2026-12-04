# SHE core 0.4.5 发布说明

> Release：`v0.4.5-core.1`
> 日期：2026-12-04
> 通道：stable

本版本修复已有 capability 仍向 OpenCode Go 发送缺失 session header 的问题。

## OpenCode Go 兼容兜底

- `HostModelProxy` 在转发前检查 capability：
  - provider 为 `opencode-go`，或 upstream 是 `opencode.ai/inference/go`；
  - 若 `x-opencode-session` 缺失，注入稳定 capability-scoped session id；
- 旧 sandbox 不需要重建或重新签发 capability 即可恢复；
- PWA route 保存后的 capability rebind 仍保留，作为长期正确配置路径；
- broker 对新 OpenCode Go route 的 header 校验保持。

## 单 route 同步修复

- Sandbox view 对单 route 也会返回 `routes: [one]`；
- 修正 Model Access 将单 route 误判为多 route 的问题；
- 保存/刷新 Provider Route 后，单 route sandbox 会正常同步 Base URL、headers 和模型白名单。

## 发布产物

```text
file:   she-core-0.4.5.tar.gz
bytes:  196813
sha256: be04ce240c29c5453927b9d04b7a6e709b374193bff58f2ad848c78cc303fbf3
```
