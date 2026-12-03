# SHE companion 0.7.95（SHE App Shell）发布说明

> Release：`v0.7.95-companion.1`
> Core：`0.3.66`（无变更）
> 日期：2026-12-03
> 通道：stable

## feishu4dsh 0.26.0 完整接入

- Connector 固定版本升级到 `0.26.0`；
- 支持 SHE 任务进度折叠：
  - Feishu：单状态卡更新 + 折叠历史；
  - DingTalk：文本终态摘要 + 最终正文；
- `@she/protocol` 使用 `0.1.2`；
- `@she/client` 使用 `v0.1.2-packages.1`；
- TaskFoldState 和 event cursor 持久化；
- companion 管理 env 新增：
  - `FEISHU4DSH_TASK_STATE_DIR`
  - `DINGTALK4DSH_TASK_STATE_DIR`

## 安装不再依赖 GitHub 下载速度

Companion bundle 现在内置当前最新已验证 connector 的三个 tarball：

```text
apps/companion/connector-assets/0.26.0/
  feishu4dsh-0.26.0.tgz
  she-client-0.1.2.tgz
  she-protocol-0.1.2.tgz
```

安装优先级：

1. companion bundle 内置资产；
2. 本地 shell tarball cache；
3. SHE Pages connector 镜像；
4. GitHub Release fallback。

所有来源都校验固定 SHA-256。  
实测从已安装 companion bundle 发起完整 connector 安装约 5 秒，主要耗时只剩 npm 依赖安装，不再受 GitHub Release 600KB tarball 下载速度影响。

其他安装器改动：

- Pages workflow 自动 staging connector mirror；
- 同版本 fast path 保留；
- npm cache 持久化；
- npm 日志降为 `error` 并关闭 progress，减少安装输出噪音。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.95-companion.1
core:    https://github.com/pancong0711/she/releases/tag/v0.3.66-core.1
```

## 发布产物

```text
file:   she-companion-0.7.95.tar.gz
bytes:  901939
sha256: a464d7191d312349cb61f31910979da7728b00feecd28ab62ee5a8f88eec5f1e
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
Vitest                                      ✓ 80 files / 391 tests
PWA production build                        ✓
companion bundle verify + launcher checksum ✓
embedded connector assets in bundle         ✓
bundled full install smoke                  ✓ ~4.9s
feishu4dsh / dingtalk4dsh --version         ✓ 0.26.0
```
