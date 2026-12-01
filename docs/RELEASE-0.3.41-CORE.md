# SHE core 0.3.41 发布说明

> Release：`v0.3.41-core.1`
> 日期：2026-12-01

## Stale Agent Registration Cleanup

`AgentRuntimeManager` 在 broker 成功返回 sandbox 列表后，会清理不再存在的 sandbox agent registration：

```text
sandbox:<sandbox-name>:<kind>
```

安全规则：

- 仅在 sandbox discovery 成功时清理；
- broker 网络/API 暂时失败时保留 registration，避免丢失用户配置；
- 非 sandbox 的 host/legacy registration 不受影响。

Repository 新增：

```ts
AgentRegistrationRepository.delete(id)
```

InMemory 与 SQLite 后端均已实现；SQLite delete 返回是否实际删除。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.41-core.1
target:  2223c527219d7d212b64e46e2de3d142719e4b93
Pages:   deployed / online SHA verified
```

## 发布产物

```text
file:   she-core-0.3.41.tar.gz
bytes:  99523
sha256: b977df933181a78f8546cf2b0969f10add16cfee11dc9082c9bf60e56062bbab
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 65 files / 295 tests
build:core                                  ✓
```
