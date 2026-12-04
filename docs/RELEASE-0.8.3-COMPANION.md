# SHE companion 0.8.3（SHE App Shell）发布说明

> Release：`v0.8.3-companion.1`
> Core：`0.4.3`
> 日期：2026-12-04
> 通道：stable

本版本修复 Model Access route 同步和 connector `@she/client` 实际解析版本检测。

## Provider Route → Sandbox 同步

- Model Access 保存/刷新 Provider Route 后，PWA 会同步已分配该 API key 的单 route sandbox。
- 使用路由自己的 Base URL、headers、allowed models，而不是旧 capability 字段。
- 支持显式清空旧 headers/allowed models，避免切换到 OpenCode Go 时仍使用旧 route，或切回其他 provider 后继续发送过期 header。
- OpenCode Go route 缺少 `x-opencode-session` 时，host credential store 会补稳定 session id；broker 也会拒绝缺失该 header 的 OpenCode Go route。

## DingTalk `SHE error: aborted`

- connector 安装状态现在按 Node 实际解析顺序检查 `@she/client`：先查 connector-local `node_modules`，再查 hoisted npm global 目录。
- 安装器会清理旧安装残留的 connector-local `@she/client`，再安装固定 `0.1.3` tarball。
- PWA 不再仅因 gateway 版本等于目标版本就显示“已是最新”；实际 `@she/client` 不等于 0.1.3 时显示需要重新安装。
- 重新安装/更新 connector 后需重启 connector 进程，使新 client 生效。

## model-proxy sidecar 自愈

- companion 升级 Core 0.4.3 后，broker 会自动检测 host model-proxy socket inode 漂移并重建 sidecar。
- 修复 Core 重启后模型请求返回 `502 host model proxy is unavailable`。

## 验证

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 82 files / 417 tests
PWA production build                        ✓
core bundle smoke                           ✓
companion bundle verify + launcher checksum ✓
```

## 发布产物

```text
file:   she-companion-0.8.3.tar.gz
bytes:  908411
sha256: 1e6c450a35df51f844873e1b5e18b4f33649e766b63c4bbbe7b429c3349cb517

file:   she-launcher.mjs
bytes:  34777
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
```
