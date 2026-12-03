# SHE companion 0.7.93（SHE App Shell）发布说明

> Release：`v0.7.93-companion.1`
> Core：`0.3.66`（无变更）
> 日期：2026-12-03
> 通道：stable

## feishu4dsh 上游最新版检查

Gateway 的 connector 安装器现在会实际查询 feishu4dsh 的 GitHub latest release，而不是只显示 SHE 内部固定版本。

- 新增 `GET /api/feishu4dsh/connector/latest`；
- 页面显示：
  - 当前已安装版本；
  - SHE 已验证版本；
  - 上游最新版本；
  - 上游版本状态；
- “检查上游并更新”会先查上游，再决定是否启动安装 job；
- 三种结果：
  - `up_to_date`：当前已是上游最新且已验证版本；
  - `newer_verified`：上游有新版且 SHE allowlist 已验证，自动安装该固定版本；
  - `newer_unverified`：上游有新版但 SHE 尚未验证，明确提示但不会自动安装；
- 上游检查失败不影响手动安装当前已验证版本，并会显示错误原因。

当前上游最新版本仍为 `0.24.2`，与 SHE 已验证版本一致。

## 安装器继续保留的优化

- 同版本 gateway 已安装时跳过下载和 `npm install`；
- connector tarball 和 npm cache 持久化；
- release 资产并行下载并校验 SHA-256；
- npm 使用 `--prefer-offline`；
- 修复 companion install job 的 `chmod` 导入缺失。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.93-companion.1
core:    https://github.com/pancong0711/she/releases/tag/v0.3.66-core.1
```

## 发布产物

```text
file:   she-companion-0.7.93.tar.gz
bytes:  268108
sha256: 91fab939cb2ce397599e39568339ededb683216e0ade72f7187c42cae8067445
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
upstream latest API smoke                   ✓
full connector install API smoke            ✓
same-version connector fast-path smoke      ✓
```
