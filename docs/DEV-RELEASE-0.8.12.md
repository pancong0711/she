# SHE dev release 0.8.12-dev.1 / core 0.4.9-dev.1

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-08
> Companion: `0.8.12-dev.1`
> Core: `0.4.9-dev.1`
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道已更新，并完成在线下载与 SHA-256 复核

## 发布基线

本版在最新 stable（Companion 0.8.10 / Core 0.4.7）之上发布新的 dev 通道版本，并融合：

- Flat Team / Agent2Agent：TeamGroup、同组 Secretary/Worker 协调、任务委派、团队联邦、deferred delivery、消息审计与 PWA Teams 工作区；
- 统一 Agent Runtime WebService：`@she/agent-runtime` 协议/client/sidecar/conformance；
- bridge / sidecar / MCP tools：Qoder legacy bridge、OpenCode remote Team MCP、Qwen Streamable HTTP MCP + deferred tool bridge、dsh ACP sidecar、Qwen Code 0 runtime worker；
- 生产 worker 镜像、runtime image manifest 和真实 Docker E2E 验证。

## 本版验证

```text
pnpm typecheck                         ✓
pnpm test                              ✓ 102 files / 513 tests
Docker runtime prompt                  ✓ OpenCode / Qwen 0 / dsh
Docker Team MCP host round-trip        ✓ OpenCode / Qwen 0 / dsh
Docker cancel                          ✓ OpenCode / Qwen 0 / dsh
Docker sidecar restart + resume        ✓ OpenCode / Qwen 0 / dsh
Docker Team MCP after restart          ✓ OpenCode / Qwen 0 / dsh
Qoder                                   skipped（本地无镜像）
```

E2E 命令：

```bash
SHE_E2E_PROMPT=1 SHE_E2E_RESTART=1 node scripts/e2e-runtime-sidecars.mjs
```

E2E 使用容器内 mock OpenAI provider，验证真实 sidecar、模型请求、MCP、取消和恢复链路，不依赖外部 provider 凭据。

## Runtime images

| Image | Image ID |
|---|---|
| `she-opencode-worker:0.1.0` | `sha256:7e9ef16c3f9bf9a60f1603400441cbedbba9360737b993dd345728a75e45ce1a` |
| `she-qwen-code0-worker:0.1.0` | `sha256:c99b771b32d7a7e0a6a7ff8ec2f99142a59dcb4465b351c52bb4635b2d30b86e` |
| `she-dsh-worker:0.1.0` | `sha256:5cb8e507be286b5d5b6981e97cfe29a48f152246d05ca61dfae9b858c3837334` |
| `she-qoder-worker:0.1.0` | pending（本环境未构建） |

## 兼容性与行为变化

- 新 dev 通道位于 stable 0.8.10 / core 0.4.7 之上；
- OpenCode 生产 sidecar 默认注册 remote Team MCP，并保留 client-MCP 兼容路径；
- Qwen Code 0 的 Team tools 通过 `tool_search` + `tool_call` 延迟发现；
- dsh / Qwen 在同一个 sidecar 内仍串行执行 prompt；
- Qoder 继续保留 legacy bridge 兼容，同时提供统一 runtime sidecar 入口。

## Bundle

```text
she-core-0.4.9-dev.1.tar.gz
sha256: e378c663bc025765f15df2888d8f6317e1c2492dfeb19d4ff992b477e6d5c627
bytes: 264636

she-companion-0.8.12-dev.1.tar.gz
sha256: fbc62ef68a1278572e7a8b1ac786f31fa34d08bfdfb6e9b2cd15b2cd2cc26582
bytes: 924469

she-launcher.mjs
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
bytes: 34777
```

## 安装

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

Release commit：`d9f16e48d93e38772fdc83762df10d4813c110d1`；buildId：`20261208185500`。

Pages dev manifest 与 bundle 已通过在线下载复核，SHA-256 与 manifest 一致。

## Known limits

- Qoder runtime image 仍未在本机构建；
- 真实外部 provider 账号、真实模型质量和 model-proxy UDS 长任务仍需在部署环境验证；
- Qwen Team MCP 依赖 `tool_search`/`tool_call` bridge，提示词需要允许 Agent 使用工具发现；
- mailbox 扫描窗口、多控制面 reconciliation lease、跨 team federation 的更多边界仍需继续验证。
