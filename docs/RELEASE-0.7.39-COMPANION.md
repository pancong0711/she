# SHE companion 0.7.39（SHE App Shell）发布说明

> Release：`v0.7.39-companion.1`
> 日期：2026-11-30

## Sandbox Agent 配置收尾

- Sandbox 生命周期：Start / Stop / Restart / Delete 已可在 Sandboxes 页面操作。
- 删除默认保留 sandbox 持久数据，可显式勾选永久删除。
- Workspace Grants 页面显示被哪些 sandbox 使用；删除运行中挂载只阻止未来使用，不自动卸载。
- Agents 诊断支持 per-agent model/variant/effort 配置。
- OpenCode adapter 将 effort 作为 variant fallback，thinking intensity 对新 session 生效。
- API key 仍只在 sandbox 内 OpenCode 配置，PWA 不接收 secret。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 55 files / 228 tests
PWA production build           ✓
```
