# SHE core 0.3.47 发布说明

> Release：`v0.3.47-core.1`
> 日期：2026-12-01

## Sandbox container recreate API

新增：

```http
POST /v1/sandboxes/:name/recreate
```

请求：

```json
{
  "image": "she-agent-opencode:2.4.3",
  "expectedBinary": "opencode"
}
```

安全行为：

- 仅允许 stopped sandbox；
- 创建临时 replacement container，沿用真实 home/workspace mounts；
- 可选在挂载后执行 `command -v <expectedBinary>`；
- 旧容器先 rename 为 backup；
- replacement rename 到稳定容器名；
- registry/audit 成功后删除 backup；
- 任一步失败则恢复旧容器，持久数据不删除；
- model-proxy capability/token 不轮换。

`@she/client` 新增 `recreate(name, input)`；DockerRuntime 新增 `renameContainer`。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.47-core.1
```

## 发布状态补充

```text
code:    f100f61
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-core-0.3.47.tar.gz
bytes:  104613
sha256: 3beccde1bedc2423b33a06d4fbd3a7fd0a634fe5c97135d5baf35fbf27fa4c2e
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 67 files / 312 tests
build:core                                  ✓
real Docker recreate + token preservation   ✓
```
