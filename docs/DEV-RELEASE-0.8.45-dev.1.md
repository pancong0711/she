# SHE dev release 0.8.45-dev.1 / core 0.4.42-dev.1

> Channel: `dev`
> Companion: `0.8.45-dev.1`
> Core: `0.4.42-dev.1`
> 主题：修复 Core 自更新 socket 竞态与显式更新通道选择
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

本版修复 `/update core dev` 与 `/update dev` 在旧 Core 运行时失败的问题，并补齐更新通道选择与 App Shell 下载进度。不修改 `@she/protocol` / `@she/client`、SQLite schema、Broker 或 model-proxy 持久化格式。

### 1. 修复 Core 自更新 socket 竞态

根因：旧 Core 的 `run-core.mjs` 退出时只向 control-plane/broker 子进程发送 SIGTERM 并等待 300ms；其 shutdown 逻辑使用 `child.killed` 判断是否需要 SIGKILL，但 Node 在发送 signal 后即把 `killed` 置为 true，导致未退出的子进程不会被强制结束。同时 companion `startCore()` 在旧子进程刚退出后立刻探测 control socket，仍可能连到尚未关闭的旧 socket，把旧进程误判为外部运行中的 Core，随后 `waitForCoreHealthy()` 因 `coreChild === null` 报：

```text
new core failed health check (core process exited before health check); rollback succeeded
```

修复：

- `run-core.mjs` 记录每个子进程的真实 exit 状态，按 exit 状态执行 SIGTERM → 等待 → SIGKILL，并在 wrapper 退出前等待子进程结束；
- companion `stopCore()` 在 Core wrapper 退出后继续等待 control/broker 两个 Unix socket 真正不可达；超时后清理残留 socket owner，再返回给更新流程；
- Core 子进程 exit/error 回调增加当前子进程身份校验，避免旧子进程迟到回调清空新 Core 引用；
- 更新流程启动新 Core 时若仍发现外部 Core 占用，立即进入明确错误与回滚，不再等待到误导性的 health check 报错。

### 2. 显式更新通道不再被环境变量反向钉住

- 显式 `/update dev` / `/update core dev` / `/update app dev` 或 `/update stable` 会选择该通道的内置 release manifest；
- 不再因为服务器设置了相反通道的 `SHE_COMPANION_MANIFEST_URL` / `SHE_CORE_MANIFEST_URL` 而检查错误通道；
- 省略通道时仍使用 `SHE_UPDATE_CHANNEL` 与已配置 manifest；
- `file://`、loopback 和自定义预览 manifest 地址继续保留，供测试和本地验证使用。

### 3. App Shell 更新进度与错误可见性

- App Shell 更新 job 现在会记录下载 companion bundle 和安装 companion 的阶段事件；
- `/update status dev` 在下载 1.9MB bundle 期间不再只显示“更新计划”而看起来卡死；
- 新 Core 启动被外部进程占用时返回明确错误并回滚。

## 升级说明

如果当前运行的是旧 dev 版本（companion `0.8.43-dev.1` 及更早），旧 companion 自身仍包含 Core 更新竞态代码，因此：

1. 先执行 `/update app dev`，让 launcher 安装并重启到修复后的 Companion；
2. 再执行 `/update core dev` 或 `/update dev` 更新 Core。

修复后的 Companion 在后续版本中执行 `/update dev` 会按 Core → App Shell 顺序正常完成。

## 预期结果

升级 Companion + Core 并重启后：

- `/update core dev` 可以在 Core 正在运行时完成下载、校验、停旧 Core、启动新 Core、健康检查与连接器重启；
- `/update dev` 可以完成 Core + App Shell 更新；
- `/update app dev` 下载期间 `/update status dev` 能看到下载/安装进度；
- 显式通道参数不再被相反通道环境变量覆盖；
- 失败时错误信息明确指出原因，不再出现误导性的 `core process exited before health check`。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 209 个测试文件 / 1082 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1262 tracked files
pnpm release:check-versions              ✓ companion=0.8.45-dev.1 core=0.4.42-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.42-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.45-dev.1
release hygiene (tracked + generated)    ✓ 1395 files scanned
```

额外本机 E2E 验证（隔离 SHE_HOME + 本地测试 manifest）：

```text
旧 companion 0.8.43-dev.1 / core 0.4.40-dev.1
  -> /update app dev
  -> launcher 重启到修复后的 companion
  -> /update core dev
  -> core 0.4.42-dev.1 健康运行  ✓
```

## 产物校验值

```text
sha256 core:      41a56a5bab6d6e30c6570ed3b6a8bc97ce9998194b710c47f8db58062e86fb28
bytes core:        408648

sha256 companion:  7774560bfb98aaff40e4abfa8f4abcca78110ade78b41c5921e47b34451b77e0
bytes companion:   1932010

sha256 launcher:   03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079
bytes launcher:    37662

sha256 companion manifest: b8bfbceea6da100b412ba6e4424a5608b2c7f46b72a1d8392f713df97e113c0f
sha256 core manifest:      ddb80b744c8d13d4f6982cf6a69b01c1c117dd7585af7ca4819ce70fea6bc577
sha256 runtime images:     53b1840205be55800d19c882ddaaa197ef7ecc2a810a726ae81bd42b8673b69e

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261220210500
source commit:     0b16f598af389ea78b53cff34b2afcf08247912f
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
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.45-dev.1`（prerelease），上传并覆盖 manifests、core/companion bundle、launcher、`runtime-image-manifest.json`、installers 与 release notes；
- Release asset digest 已复核：companion bundle `7774560bfb98aaff40e4abfa8f4abcca78110ade78b41c5921e47b34451b77e0`（1932010 bytes）、core bundle `41a56a5bab6d6e30c6570ed3b6a8bc97ce9998194b710c47f8db58062e86fb28`（408648 bytes）、launcher `03dc906563f40d2823699ac69e28d0df5457d48e063626e2142c1d4b488d5079`（37662 bytes）、两个 manifest 与 runtime image manifest 均与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.42-dev.1` / `0.8.45-dev.1`，在线下载的 core/companion bundle 与 launcher SHA-256 均与下方校验值一致；
- GitHub Actions：CI run `50628699341` success、Platform Smoke run `50628699346` success、Pages run `50628699551` success；
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向包含本次发布产物的 commit。

## 兼容性

- 不修改 `@she/protocol` / `@she/client`、SQLite schema、Broker、model-proxy capability 与历史 Provider Route 数据；
- 仅更新 Companion 的 Core 生命周期与更新通道选择逻辑，以及 Core bundle 内的 `run-core.mjs` 退出逻辑；
- 旧版本 manifest、installers 与 launcher 契约保持兼容；
- 普通 user 仍不能执行 `/update`，只有 owner 或本机用户可以更新 SHE。

## 已知限制

- 已安装在旧 companion 上的 Core 更新竞态无法由远端修复旧进程自身；必须先通过 `/update app dev` 升级 Companion 后再更新 Core；
- `SHE_*_MANIFEST_URL` 指向自定义镜像且路径与内置通道不同时，显式通道参数会保留该自定义地址，不会擅自改回 Pages；
- Linux 上残留 socket owner 自动清理依赖 `/proc`，其他平台仍由进程正常退出释放 socket。
