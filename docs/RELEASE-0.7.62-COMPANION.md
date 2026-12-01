# SHE companion 0.7.62（SHE App Shell）发布说明

> Release：`v0.7.62-companion.1`
> Core：`v0.3.43-core.1`
> 日期：2026-12-01

## Sandbox 诊断 / 修复

Sandbox 卡片新增“诊断 / 修复”面板：

- container 状态；
- 本地 image；
- persistent home；
- model-proxy internal network；
- sidecar 状态；
- capability 状态；
- sidecar token 文件。

可安全修复项：

- stopped sandbox container → start；
- stopped sidecar → start；
- missing token → rotate capability 并重建 token；
- missing sidecar container → 本地重建 sidecar image/container；
- repair 不删除 workspace/home/cache。

网络丢失、主容器缺失、镜像丢失等情况会明确提示需要重建 sandbox，不会伪造修复成功。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.62-companion.1
target:  44f3820
Pages:   deployed / online SHA verified
PWA:     diagnostics / repair panel verified
```

## 发布产物

```text
companion file:   she-companion-0.7.62.tar.gz
companion bytes:  792480
companion sha256: 93a0dd61d30faf916ff9ad2e74727233b343ea88c54f5db8a1873db0d3c94163

core file:        she-core-0.3.43.tar.gz
core bytes:       100906
core sha256:      7bebb4e476080e301c5fe5d5b428352a43377b9b41e067788c8e5a39813f5b75
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 65 files / 297 tests
build:core                                  ✓
build:companion + bundle verify             ✓
real rootless Docker E2E                    ✓
```
