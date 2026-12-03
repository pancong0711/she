# SHE companion 0.7.92（SHE App Shell）发布说明

> Release：`v0.7.92-companion.1`
> Core：`0.3.66`（无变更）
> 日期：2026-12-03
> 通道：stable

## Gateway 配置收敛

- 移除 Gateway 页面中的 legacy SecretaryRoute 编辑区；
- 新配置只通过 Connector → 专用 Secretary Agent 绑定完成；
- 旧 `/v1/secretary-routes` 后端仅作为已有安装的兼容能力保留，PWA 不再维护或展示该功能；
- 状态栏同步移除 legacy routes 计数。

## feishu4dsh 版本策略

- 当前 `latest` 即 SHE 已验证的固定版本 `0.24.2`，它也是上游当前最新 connector release；
- `latest` / `stable` 现在会解析到 `LATEST_FEISHU4DSH_CONNECTOR_VERSION`，不会在运行时跟踪上游 mutable tag；
- tarball、`@she/client`、`@she/protocol` 的 URL 和 SHA-256 继续固定；
- Gateway 页面显示“目标版本”，便于判断当前安装是否落后；
- 新上游版本接入流程：先完成协议兼容、真实安装与 health 检查，再更新固定 allowlist 和 latest 别名。

## 安装性能

- 同版本 `feishu4dsh-gateway` 和 `dingtalk4dsh-gateway` 都已可运行时，直接跳过下载和 `npm install`；
- connector release tarball 持久缓存到 `$SHE_HOME/tools/feishu4dsh/.cache/<version>/`；
- npm cache 从临时目录改为持久化 `$SHE_HOME/tools/feishu4dsh/.npm-cache/`；
- 三个 release 资产并行下载，并逐个校验 SHA-256；
- npm 安装增加 `--prefer-offline`；
- 修复 companion install job 中遗漏 `chmod` 导入的问题。

本地 smoke：

```text
首次完整安装                        成功
第二次同版本安装                    133ms，直接跳过 download + npm install
feishu4dsh-gateway --version       0.24.2
dingtalk4dsh-gateway --version     0.24.2
```

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.92-companion.1
core:    https://github.com/pancong0711/she/releases/tag/v0.3.66-core.1
```

## 发布产物

```text
file:   she-companion-0.7.92.tar.gz
bytes:  266633
sha256: 813e27904505dd2f6654dd7556d22ed6880ce7e2fd39c92bad57009bb6248752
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
Vitest                                      ✓ 80 files / 389 tests
PWA production build                        ✓
companion bundle verify + launcher checksum ✓
full connector install API smoke            ✓
same-version connector fast-path smoke      ✓
```
