# SHE core 0.3.40 发布说明

> Release：`v0.3.40-core.1`
> 日期：2026-12-01

## Agent Image Binary Probe

新增：

```text
POST /v1/images/agent-check
```

请求：

```json
{ "image": "she-opencode:latest", "binary": "opencode" }
```

走无网络、只读、无 capability 的临时容器，仅执行 `command -v <binary>`。用于在创建
model-proxy + 预装 Agent sandbox 前验证镜像内容。

## Model Proxy Detach / Reattach

新增：

```text
POST /v1/sandboxes/:name/model-proxy/detach
```

detach 会：

- revoke capability；
- 删除 sidecar token；
- 停止 sidecar；
- 保留 sandbox 和 spec 模板；
- 标记 `modelProxy.detached = true`。

再次 assign 会签发新 capability、重建 token，并在 sandbox 运行时恢复 sidecar。

## Container Last Error

`SandboxView.lastError` 暴露容器退出码/错误/OOM 等 metadata，帮助诊断 agent binary 缺失导致的 stopped。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.40-core.1
target:  89695041a27077c4b42991dd050a3f9ad80c1a48
Pages:   deployed / online SHA verified
```

## 发布产物

```text
file:   she-core-0.3.40.tar.gz
bytes:  99359
sha256: f0057e57465f3fbd69f4c299c2071d7b2616a5419e8ff070b3e6f07cedd80f82
```

## 验证

```text
tsc -b                                      ✓
vitest                                      ✓ 65 files / 294 tests
build:core                                  ✓
real rootless Docker E2E                    ✓
```

E2E 覆盖 binary probe、detach/reattach、token 重建、OpenCode Go path/header。
