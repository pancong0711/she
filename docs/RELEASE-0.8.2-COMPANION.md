# SHE companion 0.8.2（SHE App Shell）发布说明

> Release：`v0.8.2-companion.1`
> Core：`0.4.2`
> 日期：2026-12-04
> 通道：stable

本版本修复 Model Access Provider Route 配置体验、DingTalk client 升级检测和 model-proxy sidecar 镜像升级问题。

## 现场问题修复

### `modelRoute.baseUrl is required`

- Model Access 的 Base URL 改为与 Sandbox 相同的上游预设下拉；
- 根据 Provider 自动选择预设；
- 选择 OpenCode Go 自动生成 `x-opencode-session`；
- Base URL 可手工修改；
- 请求头改为可增删行编辑；
- 刷新模型前会自动尝试按 Provider 补全 Base URL；
- 仍缺失时显示可操作的中文错误。

### 刷新模型

- 保存 Base URL/header/model catalog 到对应 API Key；
- 刷新模型保留已有 per-model effort；
- 自动清理 allowedModels 中已不存在的模型。

### Sandbox 不再重复配置 Provider

Sandbox 创建和 egress→model-proxy 转换不再要求填写：

- Base URL；
- 请求头；
- 模型列表。

这些统一从选中的 Model Access Provider Route 继承。Sandbox 只保留 route 多选、quota 和 auto-configure。

### DingTalk `SHE error: aborted`

- connector 安装 fast path 现在同时检查 `@she/client` 版本；
- 即使 feishu4dsh gateway 版本未变，只要 `@she/client` 不是 `0.1.3`，安装器也会重新安装；
- Gateway 页面显示 connector 的 `@she/client` 实际版本和目标版本；
- connector 状态同时兼容 POSIX `lib/node_modules` 与 Windows `node_modules` 的 npm 全局目录布局；
- 解决“gateway 已更新但事件流仍 30 秒 aborted”的问题。

### `invalid or expired proxy capability`

- model-proxy sidecar 镜像 tag 从 `0.2.0` 升级到 `0.3.0`；
- 旧 sidecar 镜像不会被复用，broker 会构建/启动包含多 route capability 支持的新镜像；
- egress-proxy 与 model-proxy 都参与 JIT capability renewal；
- multi-route rotate/token repair 原子更新全部 token 和 routes file。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.8.2-companion.1
core:    https://github.com/pancong0711/she/releases/tag/v0.4.2-core.1
packages: https://github.com/pancong0711/she/releases/tag/v0.1.3-packages.1
```

## 发布产物

```text
file:   she-companion-0.8.2.tar.gz
bytes:  907157
sha256: 37d8944b11f614d057f4d13b17c72e6ca888d34daa9e21bbf89075815bf846e9
```

```text
file:   she-launcher.mjs
bytes:  34777
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 81 files / 403 tests
PWA production build                        ✓
companion bundle verify + launcher checksum ✓
multi-route DSH/OpenCode tests              ✓
multi-route capability lifecycle tests      ✓
```
