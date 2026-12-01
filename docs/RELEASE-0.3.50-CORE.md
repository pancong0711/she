# SHE core 0.3.50 发布说明

> Release：`v0.3.50-core.1`
> 日期：2026-12-01

## dsh managed model-proxy profile

- 新增 dsh `cordis.patch.yml` 局部 YAML merge writer；
- 使用 `yaml` document AST 修改，保留用户其他 provider、未知插件和已有注释；
- 只管理 `llm-pi-ai.providers.she-proxy` 与缺失的 `agent-default-model`；
- malformed/duplicate/unexpected 结构返回 `preserved`，不覆盖用户文件；
- dsh diagnostics 展示 profile patch 状态和路径；
- 真实 dsh headless smoke 覆盖 provider key 注入与 sandbox secret boundary。

## 主容器 /tmp exec

- dsh native-addon loader 需要在 `os.tmpdir()` dlopen 原生缓存；
- 主容器 `/tmp` 改为 `rw,exec,nosuid,size=256m`；
- sidecar `/tmp` 保持 `noexec`；
- rootfs read-only、cap-drop ALL、no-new-privileges 不变。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.50-core.1
code:    9554015
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-core-0.3.50.tar.gz
bytes:  162316
sha256: 5bd772d38e21db20f7fef16914ec14a1691fc776e562c293a7776a95366223b8
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 68 files / 323 tests
build:core                                  ✓
real Docker dsh headless model-proxy smoke  ✓
real Docker model-proxy / recreate E2E      ✓
```
