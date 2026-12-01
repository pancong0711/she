# SHE companion 0.7.48（SHE App Shell）发布说明

> Release：`v0.7.48-companion.1`
> 日期：2026-12-01

## 修复 0.7.44 无法升级到 0.7.47

0.7.47 的 companion bundle 打包脚本使用显式文件白名单，漏掉了新增的
`apps/companion/credentials.mjs`。0.7.47 进程启动时会立即报：

```text
ERR_MODULE_NOT_FOUND: .../apps/companion/credentials.mjs
```

stable supervisor 在启动宽限期内检测到新进程退出后自动回滚到旧的 0.7.44，
所以页面刷新后仍显示 0.7.44。

0.7.48 修复：

- companion bundle 改为复制全部 `apps/companion/*.mjs`，不再维护容易遗漏的显式模块白名单；
- 新增 `scripts/verify-companion-bundle.mjs`，构建时递归解析 bundle 内的相对 import，
  缺少模块、缺少 PWA dist、版本不一致都会让发布构建失败；
- 新增 companion bundle 回归测试，覆盖“source 文件存在但打包遗漏”的故障；
- 保持 supervisor 的 checksum、版本目录、current 指针与启动失败回滚逻辑不变。

## PWA Model Access

0.7.48 同时包含新的独立 Model Access 页面：

- 新增/更新/删除宿主 API key；
- secret 仅写入宿主 credential store，不回显；
- 一个 key 可通过 checkbox 分配给多个 model-proxy sandbox；
- capability rebind 保留 capability id、opaque token、TTL 和 usage；
- 展示 request/token usage；
- 文档说明 model proxy 不介入 sandbox 工具执行，流式转发开销远小于 provider 推理延迟。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.48-companion.1
target:  7fb23431f937056525ebc35b1bd16a4cac6ef84f
Pages:   https://pancong0711.github.io/she/companion-release-manifest.json
状态:    published / Pages deployed / online SHA verified
```

## 发布产物

```text
file:   she-companion-0.7.48.tar.gz
bytes:  783644
sha256: 486a6cfd60967148d50d0100a8dad76fdb64c2505c5ff17eca7a228fdbaab481
```

Pages 稳定 manifest：

```text
https://pancong0711.github.io/she/companion-release-manifest.json
```

## 升级说明

从 0.7.44 或其他旧版本：

1. 保持 companion 由 stable launcher/supervisor 启动；
2. 在 Setup / 更新中心点击检查更新；
3. 安装 `0.7.48` 并等待 companion health 返回新版本；
4. 如果旧进程不是 supervised，先停止它，再运行最新的 `start.sh` / `start.command` / `start.ps1`。

0.7.47 本身不可作为有效升级目标；0.7.48 是新目标版本。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 64 files / 280 tests
build:companion + bundle verify ✓
companion bundle startup smoke ✓
```
