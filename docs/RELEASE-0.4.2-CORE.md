# SHE core 0.4.2 发布说明

> Release：`v0.4.2-core.1`
> 日期：2026-12-04
> 通道：stable

## model-proxy sidecar 镜像升级

- 默认镜像 tag 从 `she-model-proxy-sidecar:0.2.0` 升级到 `0.3.0`；
- 新镜像支持多 route routes-file capability 注入；
- 避免升级 core 后继续复用旧 sidecar 镜像，导致请求没有正确 Authorization，host proxy 返回 `invalid or expired proxy capability`；
- broker 诊断、start/restart、health 和 repair 会检测 sidecar 的 `Config.Image` 漂移，并自动用当前镜像重建 sidecar；
- egress-proxy 与 model-proxy 均参与 JIT capability renewal；
- multi-route rotate/token repair 原子更新全部 token 和 routes file。

## Provider Route 配置收敛

- Sandbox create/convert 不再要求重复填写 Base URL/header/models；
- 从 Model Access Provider Route 继承；
- DSH/OpenCode 多 provider 与 DSH `reasoningEfforts` 保持；
- SHE `/model` 与 session 模型切换保持。

## DingTalk 稳定性

- connector fast path 现在要求 `@she/client` 0.1.3；
- connector 状态暴露 `@she/client` 实际/目标版本；
- 长 NDJSON event stream 不再 30 秒 aborted。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.4.2-core.1
packages: https://github.com/pancong0711/she/releases/tag/v0.1.3-packages.1
```

## 发布产物

```text
file:   she-core-0.4.2.tar.gz
bytes:  194333
sha256: 967e7cdee42713b1cef18059b5167e495f78c1412b4a9a12dcd0b971365217bd
```

## Verification

```text
tsc -b                                      ✓
Vitest                                      ✓ 81 files / 403 tests
core bundle real control-plane+broker smoke ✓
```
