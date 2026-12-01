# SHE core 0.3.44 发布说明

> Release：`v0.3.44-core.1`
> 日期：2026-12-01

## Egress → model-proxy 安全转换

新增 broker API：

```text
POST /v1/sandboxes/:name/model-proxy/convert
```

约束与行为：

- 只接受已停止的 `egress` sandbox；
- 复用同一 datastore 中的 home/cache/inbox/outbox/workspace；
- 替换 main container、Docker network 与 sidecar；
- issue 新 capability；token 不进入 registry/audit；
- 可选 `expectedBinary` 在提交前通过 `docker exec ... command -v` 校验；
- 失败时 revoke capability、恢复 descriptor、尽力重建旧 egress 容器；
- 成功时写入 metadata-only `sandbox.model_proxy_converted` audit，并保持 stopped。

`@she/client` 新增 `convertToModelProxy(name, input)`；`SandboxView` 增加
`networkMode`。

## Agent 镜像 provenance

broker `POST /v1/images/agent-check` 现在返回：

- image ID；
- `she.agent.id/version/package/runtime`；
- `she.agent.model-proxy-compatible`；
- `she.agent.build-schema` 与 base image。

无 label 的外部镜像仍可用，但会显示为 unmanaged。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.44-core.1
code:    becc2ef
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-core-0.3.44.tar.gz
bytes:  102681
sha256: cf70683ab4536359b4a3a4ecc4cc91b816a09949f7c0904fd6df75a282fdf957
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 65 files / 299 tests
build:core                                  ✓
real rootless Docker E2E + conversion        ✓
```
