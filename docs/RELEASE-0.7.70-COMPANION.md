# SHE companion 0.7.70（SHE App Shell）发布说明

> Release：`v0.7.70-companion.1`
> Core：`0.3.49`
> 日期：2026-12-01

## 预构建 Agent 镜像 identity pin

预构建 Agent 镜像不再只依赖可变 tag。Broker 现在可以校验并绑定：

- 本地 Docker content-addressed `expectedImageId`（`sha256:...`）；
- 可选 repository `expectedImageDigest`（`repo@sha256:...` 或裸 digest）；
- 非 secret recipe labels：`she.agent.id` / `she.agent.version`；
- `she.agent.binary` / `she.agent.package` / `she.agent.runtime` /
  `she.agent.install-prefix` / `she.agent.build-schema` 等 provenance。

`POST /v1/images/agent-check` 新增：

```json
{
  "available": true,
  "compatible": true,
  "issues": [],
  "metadata": {
    "imageId": "sha256:...",
    "agentId": "opencode",
    "agentVersion": "2.4.2",
    "binary": "opencode",
    "buildSchema": 1
  }
}
```

identity 或 recipe/version 不匹配时返回 `compatible: false` 与 metadata-only
`issues`，不会暴露 provider key、capability token 或 sidecar token。

## Sandbox 版本绑定

- `SandboxSpec.agentImage` 支持创建时 pin；
- `SandboxView.agentImage` 返回已解析的镜像 ID/digest、Agent 版本、binary 和
  `pinned` 状态；
- PWA 在预装 Agent 创建流程中先执行 binary + identity 校验，再自动 pin；
- Sandboxes 卡片显示 image ID、Agent recipe/version 与 pinned 状态；
- “用当前镜像重建容器”支持显式 `sha256:...` image ID pin。
- 外部/手工镜像如果没有 SHE recipe labels，仍可在 binary 校验通过后使用，
  但不会被伪装成版本锁定镜像。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.70-companion.1
code:    1efac78
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-companion-0.7.70.tar.gz
bytes:  802542
sha256: c44aaaca58785c64bea23dff01fbfcf4c4c2dc9b16df5167bbd70273ce39139a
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
Vitest                                      ✓ 67 files / 318 tests
build:companion + bundle verify             ✓
real Docker Agent image build + smoke       ✓ opencode 2.4.2
real Docker model-proxy / recreate E2E      ✓
```
