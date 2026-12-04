# SHE core 0.4.6 发布说明

> Release：`v0.4.6-core.1`
> 日期：2026-12-04
> 通道：stable

本版本补齐旧 OpenCode Go route 的兼容路径。

## 不再阻断旧 route 创建 sandbox

- broker 不再因为旧 Provider Route 缺少 `x-opencode-session` 而拒绝 sandbox 创建；
- Host Model Proxy 会为 provider=`opencode-go` 或 upstream=`opencode.ai/inference/go` 的 capability 自动补稳定 session id；
- 这是 0.4.5 运行时兜底的完整化，旧 API Key/sandbox 不需要重建。

## 其他

- Connector readiness 显示逻辑由 companion 0.8.6 提供更明确的重连/历史错误说明。

## 发布产物

```text
file:   she-core-0.4.6.tar.gz
bytes:  196660
sha256: cd346b7eb36dc2c159b671e85142defb0eaac1f00357d4fceb870e3067ec7dbd
```
