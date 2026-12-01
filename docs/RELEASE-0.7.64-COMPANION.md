# SHE companion 0.7.64（SHE App Shell）发布说明

> Release：`v0.7.64-companion.1`
> Core：`0.3.44`
> 日期：2026-12-01

## Egress sandbox → model-proxy 转换

PWA Sandboxes 卡片新增 **转换为 model-proxy**：

- 仅允许已 Stop 的 egress sandbox；
- 保留 `home/cache/inbox/outbox/workspace`；
- 删除旧 egress 容器，创建 per-sandbox internal network 与 model-proxy sidecar；
- 新 capability token 只写入 sidecar 挂载的 0600 文件；
- 可选预检保留 home/PATH 中的 Agent binary；
- 失败时撤销 capability、恢复 descriptor 并尽力重建旧 egress container；
- 成功后保持 stopped，需要用户显式 Start。

沿用 broker `POST /v1/sandboxes/:name/model-proxy/convert` 与
`docs/SANDBOX-MODEL-PROXY-CONVERSION.md`。

## Agent 镜像可观测性与自动重建

- `agent-image-build` 写入 `she.agent.*` labels：Agent id/version/package/runtime、
  model-proxy compatibility、build schema、base image。
- broker `agent-check` 返回 image ID 与非 secret build metadata。
- PWA 检查结果显示 managed/unmanaged 来源与 Agent 版本。
- 预装模式在镜像校验失败时自动以 `--no-cache` 重建受管 Agent 镜像并复检一次。
- 修复 Sandboxes 创建表单校验 `maxEstimatedCostUsd` 却未发送的问题。

## 发布产物

```text
file:   she-companion-0.7.64.tar.gz
bytes:  794890
sha256: 6e5bc3cdfe58af695551e2545f7941e1b9d57763ff72b62319d148f83b666195
```

```text
file:   she-launcher.mjs
bytes:  32660
sha256: 16fd7b8f5f90dff4652b6a7349c8c5b95e6e6ee85b0c6db49da63f7cf79e0bd9
```

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.64-companion.1
code:    becc2ef
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 65 files / 299 tests
build:companion + bundle verify             ✓
build:core                                  ✓
real rootless Docker E2E + conversion        ✓
```
