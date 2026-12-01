# SHE core 0.3.49 发布说明

> Release：`v0.3.49-core.1`
> 日期：2026-12-01

## Agent image identity pin 与版本绑定

- `SandboxAgentImagePin` 支持 `expectedImageId`、`expectedImageDigest`、
  `expectedAgentId`、`expectedVersion` 和 `requireMetadata`；
- `SandboxAgentImageCheckResult` 新增 `compatible` / `issues` 与更完整的
  non-secret image metadata；
- Docker runtime 新增 `inspectImage()`，通过一次
  `docker image inspect --format '{{json .}}'` 获取 image ID、RepoDigests、
  labels 和 size；
- sandbox create / recreate / egress→model-proxy conversion 在提交前校验 pin，
  失败即拒绝，不创建半成品容器；
- broker registry 和 `SandboxView` 持久化/展示已解析的 `agentImage` metadata；
- `SandboxAgentImageMetadataView` 新增 `binary`、`installPrefix`、
  `imageDigest` 与 `pinned`。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.49-core.1
code:    pending
CI:      pending
Pages:   pending
```

## 发布产物

```text
file:   she-core-0.3.49.tar.gz
bytes:  108786
sha256: b5a9518b2c4e0486a7a23ea5ebfe88e90fd52d966ac8ffad928c9c5a80d8c367
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 67 files / 318 tests
build:core                                  ✓
real Docker model-proxy / recreate E2E      ✓
```
