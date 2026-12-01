# SHE core 0.3.37 发布说明

> Release：`v0.3.37-core.1`
> 日期：2026-12-01

## Sidecar 镜像本地自动构建

Broker 的 model-proxy sidecar 获取流程改为：

1. `docker image inspect` 检查配置的 sidecar 镜像；
2. 不存在时寻找本地 Node-capable base image：
   - `SHE_MODEL_PROXY_SIDECAR_BASE_IMAGE`，默认 `she-sandbox-node:24.04`；
   - 否则使用当前 sandbox 已拉取的镜像；
3. 在 `SHE_HOME/sandboxes/.sidecar-build-*` 生成临时 build context；
4. 执行：

```text
docker build --pull=false --network none
```

5. 成功后以 `SHE_MODEL_PROXY_SIDECAR_IMAGE` tag 启动 sidecar；
6. 失败则统一 rollback sandbox/network/capability，并返回可操作错误。

这样可以避免 local-only sidecar tag 被错误地发往 Docker Hub，也兼容 daocloud / 1ms.run 等镜像源环境。

## 安全

- build context 只在本地生成并清理；
- 不访问 registry；
- 不把 provider key、capability token 或 sandbox home 放入 build context；
- sidecar 仍然只读挂载 UDS 和 capability token 目录；
- 失败保持 fail closed。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.37-core.1
target:  ff2a35f263f32bfedd68dbfaa6445d624b5fa037
Pages:   deployed / online SHA verified
```

## 发布产物

```text
file:   she-core-0.3.37.tar.gz
bytes:  97344
sha256: 2a5e8e8ac63a3ecc57d5a5353eba5024e127d895dcf1918139dc10974f4498a1
```

## 验证

```text
tsc -b                                      ✓
vitest                                      ✓ 64 files / 286 tests
build:core                                  ✓
real rootless Docker E2E                    ✓
```

E2E 先删除 `she-model-proxy-sidecar:0.1.0`，验证 broker 从本地 sandbox base image 自动构建，并完成 capability、rotation、assignment、cost、audit、health 全流程。
