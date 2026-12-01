# SHE companion 0.7.61（SHE App Shell）发布说明

> Release：`v0.7.61-companion.1`
> Core：`0.3.42`（无变更）
> 日期：2026-12-01

## 勾选预装 Agent 后自动构建镜像

之前流程要求用户先点“构建预装镜像”，再创建。若只勾选“镜像已预装该 Agent”并直接创建，会继续使用
`node:24-bookworm` 并报：

```text
镜像 ... 中没有找到 Agent binary "opencode"
```

现在：

- 如果勾选预装 Agent；
- 且 image 仍是 recipe 的 base image；
- 点击创建时自动运行 `agent-image-build`；
- 构建日志实时显示；
- 成功后自动替换 image 和预装模式；
- 再次执行 broker `agent-check`；
- 只有 binary 验证通过后才创建 sandbox。

如果用户选择的是自定义镜像而不是 recipe base，则不会自动覆盖，仍会显示 binary 缺失错误。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.61-companion.1
target:  f8d4492329d6c493576d1f3d04f8dff458f3f448
Pages:   deployed / online SHA verified
```

## 发布产物

```text
file:   she-companion-0.7.61.tar.gz
bytes:  791838
sha256: badf23872e15cce8b76d077de98f2d17a348b2f2e781d43a778cafcc8911187c
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 65 files / 297 tests
build:companion + bundle verify             ✓
```
