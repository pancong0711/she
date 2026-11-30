# SHE core 0.3.8 发布说明

> Release：`v0.3.8-core.1`
> 日期：2026-11-30

## Sandbox image pull streaming

- `DockerRuntime` 新增显式 `pull()`；
- broker 新增 `POST /v1/images/pull` NDJSON 进度流；
- 镜像存在时直接返回 cached；
- 不存在时流式输出 docker pull stdout/stderr；
- 不再设置 600 秒总超时；
- 仅当连续 120 秒无 Docker 输出时判定 stalled；
- `SHE_DOCKER_PULL_STALL_TIMEOUT_MS` 可覆盖；
- 创建容器仍先确保镜像存在，再 `docker run --pull=never`。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 45 files / 153 tests
core bundle build              ✓
```
