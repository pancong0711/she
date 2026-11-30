# SHE core 0.3.7 发布说明

> Release：`v0.3.7-core.1`
> 日期：2026-11-30

## 修复

### Docker 镜像拉取被 20 秒超时误杀

Broker 的 Docker CLI 运行时原先对所有 `docker` 命令统一使用 20 秒超时。`docker run`
在本地没有镜像时会先拉取镜像，Nodebook 镜像通常需要远大于 20 秒，因此创建
sandbox 会在拉取中途被终止，表现为：

```text
docker run failed: Command failed: docker run ...
...
Pulling fs layer
Download complete
Pull complete
```

这不是 npm/agent 安装失败，而是镜像尚未拉完时 bridge 已超时。

修复：

- 创建容器前先显式执行 `docker image inspect`；
- 镜像不存在时调用 `docker pull`，默认超时 **600 秒**；
- 可通过 `SHE_DOCKER_PULL_TIMEOUT_MS` 覆盖；
- 真正 `docker run` 使用 `--pull=never`，避免把拉取错误混入启动错误；
- 错误消息包含 stderr/stdout 尾部，区分拉取失败、超时和启动失败。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 45 files / 151 tests
core bundle build              ✓
```
