# SHE companion 0.7.69（SHE App Shell）发布说明

> Release：`v0.7.69-companion.1`
> Core：`0.3.48`
> 日期：2026-12-01

## Model Proxy Sandbox 的 Agent HTTP 隧道

修复现象：

```text
sandbox: running
agent: starting
agent endpoint: unavailable
0 models
```

根因：

- model-proxy main container 只连接 Docker internal network；
- Docker 不会为 internal-only network 发布 `NetworkSettings.Ports`；
- rootless host 也不能直接访问容器 internal IP；
- 因此 OpenCode HTTP runtime 的 host-published TCP endpoint 永远不可用。

新方案：

```text
main container (internal only)
  <- sidecar 0.2.0 internal network
  <- host Unix socket <sandbox>/agent-runtime/agent.sock
  <- control-plane HTTP transport
```

- 不发布 Agent TCP 端口；
- 不扩大 main container egress；
- sidecar 仍为 read-only rootfs、cap-drop ALL、internal-only network；
- OpenCode health/diagnostics/prompt 都可通过 UDS 访问。

## Agent disabled 语义修复

新增 `disabledByUser`：

- 用户显式禁用 -> `disabled by user`，显示 Enable 按钮；
- health 不可路由 -> 显示 `unhealthy` / `not routable`，不再误报“用户禁用”；
- 诊断 check 明确写 “agent is not routable because health is unhealthy”。

## 已有 sandbox 修复步骤

1. 更新 Companion `0.7.69` + Core `0.3.48`；
2. 打开 Sandboxes；
3. 对 sandbox 点击“诊断 / 修复”；
4. broker 会检测 Agent tunnel socket 缺失，自动构建/重建 `she-model-proxy-sidecar:0.2.0`；
5. 回到 Agents 点击“测健康”；
6. 如果此前确实点击过禁用，点“启用”；
7. Agent endpoint 应显示为 `unix:///.../agent-runtime/agent.sock`，health 变为 healthy。

如果修复未成功，可对 stopped sandbox 点击“用当前镜像重建容器”；该操作也会刷新 sidecar tunnel，且保留 capability/token。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.69-companion.1
code:    07e855b
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-companion-0.7.69.tar.gz
bytes:  801767
sha256: 62d5925b59c49ec3273d43af2b9ae2c452c0406192172bcaf641f3a83d6fa4d5
```

```text
file:   she-launcher.mjs
bytes:  32660
sha256: 16fd7b8f5f90dff4652b6a7349c8c5b95e6e6ee85b0c6db49da63f7cf79e0bd9
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 67 files / 315 tests
build:companion + bundle verify             ✓
real Docker sidecar Agent UDS tunnel        ✓
real Docker container recreate + token keep ✓
```
