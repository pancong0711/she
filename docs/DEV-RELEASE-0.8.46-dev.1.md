# SHE dev release 0.8.46-dev.1 / core 0.4.43-dev.1

> Channel: `dev`
> Companion: `0.8.46-dev.1`
> Core: `0.4.43-dev.1`
> 主题：更新状态诊断、manifest 缓存失效与 broker 残留进程回收
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

本版针对“`/update status dev` 显示 App Shell 无需更新但 Core 有更新”的排查继续加固更新链路。App Shell 已是最新、Core 仍有更新本身是合法的中间状态；但本次修复了会造成核心更新失败或状态误判的剩余问题。不修改 `@she/protocol` / `@she/client`、SQLite schema、Broker 或 model-proxy 持久化格式。

### 1. 残留 socket 清理识别 broker

- `isAllowedCoreProcess` 之前只识别 `control-plane.mjs`、`she-control-plane` 和 `run-core.mjs`，不识别 core bundle 中的 `broker.mjs` / `she-broker`；
- 旧 Core 停止期间如果 broker 子进程未及时退出，socket-owner 回收会因“unverified process”而无法终止它；
- 现在 control-plane、broker、run-core 都能被识别并安全回收，避免 `core sockets remained reachable after stopping core`。

### 2. 避免 GitHub Pages manifest 缓存导致 App Shell 假“无更新”

- GitHub Pages 对 manifest 返回 `cache-control: max-age=600`；
- Companion 与 launcher 拉取远程 manifest 时增加缓存破坏参数 `_she_ts`，保证每次检查都能获得最新版本；
- `file://`、loopback 与自定义本地预览 manifest 不加参数，保持测试兼容。

### 3. 更新版本判断以 semver 为准

- 之前如果环境中存在 `SHE_BUILD_ID`，Companion 更新检查会优先比较 buildId，可能掩盖更高的 semver 版本；
- 现在版本号更高一定判定为需要更新；只有版本号完全相同时才用 buildId 判断同版本重建。

### 4. 最近更新 job 摘要跨重启保留

- 之前 Companion 因 App Shell 自更新重启后，内存中的 `latestSheUpdateJobId` 丢失，`/update status` 看不到上一次 Core 更新失败原因；
- 现在每次 `she-update` job 结束都会写入 `state/last-she-update.json`；
- Companion 重启后，`/update status [stable|dev]` 仍会显示最近一次更新 job 的状态、退出码和最后的错误/进度详情。

## 排查说明：App Shell 无需更新 + Core 有更新

`/update status dev` 中：

- App Shell 当前版本等于线上最新版时显示“本机已是最新 / 无需更新”，这是正确状态；
- Core 当前版本低于线上版本时显示“线上有更新可用”。

这只说明 App Shell 已经升级完成，而 Core 尚未升级。若 Core 更新失败，请查看 `/update status dev` 返回的“最近更新任务”详情；本版修复后会保留重启前的 job 详情，便于判断是下载、SHA 校验、停旧 Core、启动新 Core 还是健康检查阶段失败。

## 升级说明

从旧版升级：

1. 先执行 `/update app dev` 更新 Companion；
2. Companion 重启后执行 `/update core dev`；
3. 如两者都需要更新，也可在修复后的 Companion 上直接执行 `/update dev`。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 209 个测试文件 / 1083 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1263 tracked files
pnpm release:check-versions              ✓ companion=0.8.46-dev.1 core=0.4.43-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.43-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.46-dev.1
release hygiene (tracked + generated)    ✓ 1396 files scanned
```

本机验证：

```text
completion released 0.8.45 + core 0.4.40 -> /update core dev -> core 0.4.42  ✓
release build 0.8.46 + core 0.4.43 smoke / bundle verify                    ✓
```

## 产物校验值

```text
sha256 core:      7435f78f735933fae7cf2fff56d1c0e75d07aa53b9e18f88708ee8460e4091d4
bytes core:        408648

sha256 companion:  145b7a33208bfe48d2c83c9a562d8d80774f1b38448b7ed586c4e534ceb0792b
bytes companion:   1932714

sha256 launcher:   7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:    37987

sha256 companion manifest: dc48e4ad2de9f76e7df90c90fc8b06655d0c86cd00350b6b89189127a31d1328
sha256 core manifest:      c5686d5c62507660e9616e01c33ba0bd4691b4f45fa3925065d3423ec2321629
sha256 runtime images:     7a2c32f3f23c5391dec09bfb9219ff725751f8788e9c847beadd62fbfd103d3b

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261220213500
source commit:     e00020122387816cd8f2ab3974e626f99ef3bfc7
```

## 安装与更新

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Pages dev channel：

```text
https://pancong0711.github.io/she/dev/core-release-manifest.json
https://pancong0711.github.io/she/dev/companion-release-manifest.json
```

Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## 发布状态

- 本地产物已构建并完成 core bundle smoke、companion bundle 校验、PWA build 与 release hygiene 扫描；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.46-dev.1`（prerelease），上传并覆盖 manifests、core/companion bundle、launcher、`runtime-image-manifest.json`、installers 与 release notes；
- Release asset digest 已复核：companion bundle `145b7a33208bfe48d2c83c9a562d8d80774f1b38448b7ed586c4e534ceb0792b`（1932714 bytes）、core bundle `7435f78f735933fae7cf2fff56d1c0e75d07aa53b9e18f88708ee8460e4091d4`（408648 bytes）、launcher `7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997`（37987 bytes）、两个 manifest 与 runtime image manifest 均与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.43-dev.1` / `0.8.46-dev.1`，在线下载的 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions：CI run `50633421665` success、Platform Smoke run `50633421719` success、Pages run `50633421668` success；
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向包含本次发布产物的 commit。

## 兼容性

- 不修改 `@she/protocol` / `@she/client`、SQLite schema、Broker、model-proxy capability 与历史 Provider Route 数据；
- 仅更新 Companion 更新/诊断逻辑、launcher manifest 拉取和 core bundle 版本；旧 manifest 与安装契约保持兼容；
- `state/last-she-update.json` 为新增诊断状态文件，不参与业务数据与安全边界。

## 已知限制

- `state/last-she-update.json` 只保存最近一次 `she-update` job 摘要，不保存每次历史的完整日志；
- 如果 Companion 不是由 launcher/supervisor 启动，App Shell 自更新仍会被拒绝，但 `/update core dev` 可继续使用；
- 如果线上 manifest 不可达，`/update status` 会显示检查错误且保留本机版本。
