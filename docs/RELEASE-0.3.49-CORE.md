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
code:    1efac78
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-core-0.3.49.tar.gz
bytes:  108792
sha256: e149a6ce902b3ce3ad681d259df6a57316b16fc716f4d3cc11ff10ac50f6d533
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 67 files / 318 tests
build:core                                  ✓
real Docker model-proxy / recreate E2E      ✓
```
