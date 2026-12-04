# SHE companion 0.8.5（SHE App Shell）发布说明

> Release：`v0.8.5-companion.1`
> Core：`0.4.5`
> 日期：2026-12-04
> 通道：stable

本版本修复 Model Access 单 route 分配 UI 和 route 同步判断。

## 单 route 修复

- Sandbox view 中有且只有一个 route 时，Model Access 仍显示分配复选框；
- Provider Route 保存/刷新会同步单 route sandbox；
- 只有 2 个及以上 route 才提示由 Sandbox 流程管理，避免误改多 route 配置。

## OpenCode Go

- Core 0.4.5 的 host model proxy 会为已有旧 capability 自动补稳定的 `x-opencode-session`；
- 不需要等待 Provider Route 重新保存即可解决 `MissingSessionID` 400。

## Connector

- 继续使用 connector-local → hoisted 的 `@she/client` 实际版本检测；
- 更新 Companion 后仍需在 Gateway 页面确认实际 client 为 `0.1.3`，不一致时点击重装并重启 connector。

## 发布产物

```text
file:   she-companion-0.8.5.tar.gz
bytes:  908308
sha256: 9bac3fb468777d82adb4c2329d6446d3c5bac4e02ced5b5f0b7477e70c50feec

file:   she-launcher.mjs
bytes:  34777
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
```
