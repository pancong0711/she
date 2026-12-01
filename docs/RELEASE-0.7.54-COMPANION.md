# SHE companion 0.7.54（SHE App Shell）发布说明

> Release：`v0.7.54-companion.1`
> Core：`v0.3.39-core.1`
> 日期：2026-12-01

## OpenCode Go 与上游请求头

Sandbox 创建表单新增：

```text
OpenCode Go
Base URL: https://opencode.ai/inference/go/openai/v1
Header:   x-opencode-session
```

- 选择 OpenCode Go 时自动生成稳定 UUID 作为 session id；
- 可手动修改 header 值；
- 支持添加/移除任意安全的上游请求头；
- 禁止覆盖 `authorization`、`host`、cookie、Content-Length 和 hop-by-hop headers；
- provider API key 仍只保存在宿主 credential store，不进入 header 编辑器。

proxy 会把 capability 的 `upstreamHeaders` 注入 provider 请求，并覆盖 sandbox 发来的同名值；
capability credential rebind 会保留 header 配置。

## Model-proxy start 自修复

修复 stopped 的 model-proxy sandbox 无法 start：

- 启动前检查 sidecar capability token 文件；
- 文件缺失时通过 control-plane 轮换现有 capability，并原子重建 token；
- 然后启动 sidecar 和 sandbox；
- sandbox 启动失败时停止 sidecar，避免半启动；
- PWA 对 `unknown` 状态也显示 Start。

启动自修复会写入 audit：

```text
sandbox.model_proxy_token_repaired
```

## Docker 镜像缓存

Docker image 由 daemon 全局缓存复用：

- 同一 image 不需要每个 sandbox 重复下载；
- PWA pull 先检查 local image；
- sidecar 镜像首次本地构建后复用；
- sandbox 的 home/cache/workspace 仍隔离。

## 发布状态

```text
companion release: https://github.com/pancong0711/she/releases/tag/v0.7.54-companion.1
core release:      https://github.com/pancong0711/she/releases/tag/v0.3.39-core.1
target commit:     03fb19c3964562e2e0a6ce3b03c0e18d1be4d670
Pages manifests:   deployed
online SHA:        companion/core verified
PWA asset:         OpenCode Go / x-opencode-session / header editor verified
```

## 发布产物

```text
companion file:   she-companion-0.7.54.tar.gz
companion bytes:  787493
companion sha256: eeabe48be840f624328e907b89b4a767d28a972adf1e30e0a2815950cf9d7d81

core file:        she-core-0.3.39.tar.gz
core bytes:       98402
core sha256:      ee5b10ffad0615a7867c62670215954db4fabf72e4315b1d4cac25937f4ba27f
```

## 验证

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 64 files / 289 tests
build:core                                  ✓
build:companion + bundle verify             ✓
real rootless Docker E2E                    ✓
  opencode-go path                          ✓
  x-opencode-session header                 ✓
  token repair after stop                   ✓
  restart + proxy health                    ✓
```
