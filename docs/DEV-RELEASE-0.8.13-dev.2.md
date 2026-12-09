# SHE dev release 0.8.13-dev.2 / core 0.4.10-dev.2

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-09
> Companion: `0.8.13-dev.2`
> Core: `0.4.10-dev.2`
> 状态：修复 Qwen Code 0 在 rootless Docker 下的 sidecar 启动失败。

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
pnpm typecheck                 ✓
pnpm test                      ✓
Qwen Code 0 worker image build ✓
Qwen Code 0 sidecar health     ✓
Qwen 0 prompt/Team MCP/cancel/restart E2E ✓
```

## 升级说明

- 已在旧 `0.8.13-dev.1` 上创建过 Qwen Code 0 sandbox 的用户，需要：
  1. 在 PWA 更新到 `0.8.13-dev.2`；
  2. 重建 Qwen Code 0 worker 镜像；
  3. Stop 旧 sandbox；
  4. 使用新镜像执行“用当前镜像重建容器”，或重新创建 sandbox。
- 仅更新 Companion/Core 不会自动替换已经在运行的旧容器 rootfs。
