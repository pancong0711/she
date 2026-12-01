# SHE companion 0.7.59（SHE App Shell）发布说明

> Release：`v0.7.59-companion.1`
> Core：`v0.3.42-core.1`
> 日期：2026-12-01

## Sandbox 容器日志诊断

Sandbox 卡片新增“查看容器日志”面板：

- 按需读取最近 200 行；
- 支持刷新；
- 显示 bootstrap/npm/agent 启动失败原因；
- 日志只在本机 PWA 显示；
- 不写入 event、artifact 或 audit。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.59-companion.1
target:  70f89fb3aa19261c3d734e79ade794fa5b623809
Pages:   deployed / online SHA verified
PWA:     container log diagnostics verified
```

## 发布产物

```text
companion file:   she-companion-0.7.59.tar.gz
companion bytes:  791627
companion sha256: 4387ddd1eabdb36eb4caa0b76afea376123c221ae52b5277152d943a6f910647

core file:        she-core-0.3.42.tar.gz
core bytes:       99865
core sha256:      646a3f05d9dae2dd44fd409c0aba6a3461646f96a05daba672bec2dc9d1dec86
```

## 验证

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 65 files / 297 tests
build:core                                  ✓
build:companion + bundle verify             ✓
real rootless Docker E2E                    ✓
  container startup log read                ✓
```
