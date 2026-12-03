# SHE companion 0.7.94（SHE App Shell）发布说明

> Release：`v0.7.94-companion.1`
> Core：`0.3.66`（无变更）
> 日期：2026-12-03
> 通道：stable

## feishu4dsh Connector 升级到 0.26.0

- 新增 SHE 任务进度折叠支持：
  - Feishu 单状态卡原地更新 + 折叠历史；
  - DingTalk 文本终态摘要 + 最终正文；
- TaskFoldState / event cursor 持久化，重放/重启不重复建卡或发最终正文；
- `@she/protocol` 升级到 `0.1.2`，客户端包使用 `v0.1.2-packages.1`；
- connector 升级仍保留 0.24.2 的固定回滚条目；
- companion-managed env 新增：
  - `FEISHU4DSH_TASK_STATE_DIR`
  - `DINGTALK4DSH_TASK_STATE_DIR`

## 安装速度与可用性

- connector 资产优先从 SHE Pages 镜像下载：
  - `https://pancong0711.github.io/she/connectors/<version>/<file>`
- GitHub Release 作为 fallback，两个来源都使用同一个固定 SHA-256 校验；
- Pages workflow 新增 connector 资产 staging 步骤；
- 上游最新版本检查会显示 `0.26.0`，并判断已验证 / 未验证；
- 同版本安装继续走 fast path，不重复下载或 npm install；
- tarball 与 npm cache 继续持久化。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.94-companion.1
core:    https://github.com/pancong0711/she/releases/tag/v0.3.66-core.1
```

## 发布产物

```text
file:   she-companion-0.7.94.tar.gz
bytes:  268776
sha256: f46bb4e7f6b5e681eb902d0d27badb71247aa401db5e91a027676f38ee69e8f9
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
feishu4dsh 0.26.0 local install smoke       ✓
latest release API reports 0.26.0           ✓
```
