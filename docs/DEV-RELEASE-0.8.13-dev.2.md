# SHE dev release 0.8.13-dev.2 / core 0.4.10-dev.2

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-09
> Companion: `0.8.13-dev.2`
> Core: `0.4.10-dev.2`
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新并完成 SHA-256 复核。

## 根因

Qwen Code 0 runtime-worker 镜像原先 `USER agent`（UID 1000）。broker 会把宿主持久目录 bind mount 到 `/home/agent`；在 rootless Docker 中该目录在容器内显示为 root-owned，UID 1000 的 Qwen daemon 无法读取：

```text
Cannot read operator sandbox policy from /home/agent/.qwen/settings.json:
EACCES: permission denied
```

随后 `she-qwen-code0-start` 等待 Qwen daemon `/health` 超时退出，control-plane 诊断表现为：

```text
Qwen Code 0 sidecar is unavailable: fetch failed
```

## 修复

- runtime-worker 镜像不再切换到编号用户，改为与现有通用预装 Agent 镜像一致的容器内 root。
- 沙箱仍保留以下隔离边界：
  - read-only rootfs；
  - `--cap-drop ALL`；
  - `--security-opt no-new-privileges`；
  - 仅 `/home/agent`、`/cache`、`/workspace`、`/tmp` 可写；
  - CPU、内存和 PID 限制。
- 新增回归断言：生成的 Qwen Code 0 runtime-worker Dockerfile 不得包含 `USER agent`。
- 真实 Docker 验证：宿主 home bind mount 下 Qwen daemon 启动、sidecar `/v1/health` 可达。

## 验证

```text
pnpm typecheck                          ✓
pnpm test                               ✓ 102 files / 515 tests
Qwen Code 0 worker image build          ✓
Qwen Code 0 sidecar /v1/health          ✓
Qwen 0 prompt/Team MCP/cancel/restart   ✓
CI                                      ✓ success
Pages                                   ✓ success
```

## Release assets

```text
Build ID: 20261209215402
Release commit: 5f56574ee9aed4d48fa44906440aa287e1f57197

she-core-0.4.10-dev.2.tar.gz
sha256: 7ea96518599f671531e00bca6116d06bda4707dd556558319a248de3ebffc81f
bytes: 264653

she-companion-0.8.13-dev.2.tar.gz
sha256: 82e686fc0b37ce71556b467b01bba48b4e307322b42ff16d60f0b5929adef913
bytes: 942261

she-launcher.mjs
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
bytes: 34777

runtime-image-manifest.json
sha256: 6378af7043f8af3ce3ffcac78d19b99bfd298bb760f170aa77f43208a3f94835
```

Qwen Code 0 worker image：

```text
image: she-qwen-code0-worker:0.1.0
imageId: sha256:a657472ac2891df2dc5a3eb1f4a161f8993d03be78cc4283037d7ee639ab8207
port: 4102
```

## 升级说明

- 已在旧 `0.8.13-dev.1` 上创建过 Qwen Code 0 sandbox 的用户，需要：
  1. 在 PWA 更新到 `0.8.13-dev.2`；
  2. 重建 Qwen Code 0 worker 镜像；
  3. Stop 旧 sandbox；
  4. 使用新镜像执行“用当前镜像重建容器”，或重新创建 sandbox。
- 仅更新 Companion/Core 不会自动替换已经在运行的旧容器 rootfs。
