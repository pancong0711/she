# SHE companion 0.8.7（SHE App Shell）发布说明

> Release：`v0.8.7-companion.1`
> Core：`0.4.7`
> 日期：2026-12-04
> 通道：stable

## OpenCode Go header 全自动维护

- Model Access 中 `x-opencode-session` 显示为 SHE 自动生成并维护的只读字段；
- 提供“重新生成”按钮，但正常使用不需要碰它；
- 如果把 value 误填成 `x-opencode-session`，读取、保存和 host proxy 转发都会自动替换为有效 session id；
- 不需要重建 API Key、sandbox 或 capability。

## Connector

- 实际 `@she/client` 已是 0.1.3 时不再有 30 秒 event-stream timeout；
- Gateway 诊断继续区分 transport 重连和 SHE runtime 错误。

## 发布产物

```text
file:   she-companion-0.8.7.tar.gz
bytes:  909054
sha256: e917baddd15d97cd82e0379ed968aa30c2af1866f2b3d9ee8b6af71d67d0b600

file:   she-launcher.mjs
bytes:  34777
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
```
