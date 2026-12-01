# SHE companion 0.7.57（SHE App Shell）发布说明

> Release：`v0.7.57-companion.1`
> Core：`v0.3.41-core.1`
> 日期：2026-12-01

## 删除 Sandbox 后清理 Agent

Agent registry 之前会把历史 `sandbox:<name>:<kind>` registration 一直保留为 disabled/unhealthy，导致 Agents 页面出现已删除 sandbox 的 agent。

现在：

- 当 broker 成功返回 sandbox 列表时，未再出现的 sandbox agent registration 会从持久化 registry 删除；
- broker 暂时不可用时不会误删，只将已知 registration 显示为 disabled/unhealthy；
- Agents 页面每 30 秒静默刷新 registry；
- 已删除 sandbox 对应 agent 不再长期显示。

## 发布状态

```text
companion release: https://github.com/pancong0711/she/releases/tag/v0.7.57-companion.1
core release:      https://github.com/pancong0711/she/releases/tag/v0.3.41-core.1
target commit:     2223c527219d7d212b64e46e2de3d142719e4b93
Pages manifests:   deployed
online SHA:        companion/core verified
```

## 发布产物

```text
companion file:   she-companion-0.7.57.tar.gz
companion bytes:  789677
companion sha256: 7cc18a145392f9f326c2b089b9eebb1e8c1ec9f4155b3667b217b727f028902f

core file:        she-core-0.3.41.tar.gz
core bytes:       99523
core sha256:      b977df933181a78f8546cf2b0969f10add16cfee11dc9082c9bf60e56062bbab
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 65 files / 295 tests
build:core                                  ✓
build:companion + bundle verify             ✓
```

新增测试覆盖：

- sandbox 消失后 registration 删除；
- broker 离线时 registration 保留；
- SQLite `delete` 幂等。
