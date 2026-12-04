# SHE companion 0.7.96（SHE App Shell）发布说明

> Release：`v0.7.96-companion.1`
> Core：`0.3.66`（无变更）
> 日期：2026-12-04
> 通道：stable

## 修复 Connector 更新状态误判

上一版 Gateway 只比较：

```text
上游最新版本 == SHE 已验证版本
```

因此会出现：

```text
已安装：0.24.2
SHE 已验证：0.26.0
上游最新：0.26.0
状态：已是最新已验证版本   ← 错误
```

现在会同时比较两个已安装 gateway：

```text
feishu4dsh-gateway 版本
dingtalk4dsh-gateway 版本
SHE 已验证目标版本
```

只有两个 gateway 都存在、版本一致且不低于目标版本时，才显示“已是最新已验证版本”。  
如果任一 gateway 为旧版本或两者版本不一致，状态会显示：

```text
有新版本可更新到 0.26.0
```

并允许“检查上游并更新”真正启动安装 job。

同时修正：

- 上游出现未验证新版本时，不再阻止安装当前 SHE 已验证版本；
- 如果当前安装版本低于已验证版本，仍会先升级到已验证版本；
- 只有已安装版本已经等于已验证版本时，才提示上游新版本尚未验证。

## Connector 安装路径

- Companion bundle 内置 `feishu4dsh 0.26.0` 所需三个 tarball；
- 安装优先使用 bundle 内置资产；
- Pages mirror 和 GitHub Release 仅作为非内置版本的 fallback；
- 所有资产继续校验固定 SHA-256。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.96-companion.1
core:    https://github.com/pancong0711/she/releases/tag/v0.3.66-core.1
```

## 发布产物

```text
file:   she-companion-0.7.96.tar.gz
bytes:  902244
sha256: 0e5d0738334397b9ee8cb26e3f30a4e748c6fb077ef5c2da1e766d06fc1fd298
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
Vitest                                      ✓ 81 files / 394 tests
PWA production build                        ✓
companion bundle verify + launcher checksum ✓
embedded connector assets in bundle         ✓
old 0.24.2 → verified 0.26.0 update smoke   ✓
```
