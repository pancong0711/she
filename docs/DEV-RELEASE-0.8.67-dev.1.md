# SHE dev release 0.8.67-dev.1 / core 0.4.64-dev.1

> Channel: `dev`
> Companion: `0.8.67-dev.1`
> Core: `0.4.64-dev.1`
> 主题：安全审核整改——宿主机挂载边界、附件配额/TTL、事件流背压与 model-proxy DNS pinning
> 状态：已发布并完成线上复核；GitHub Release `dev` 资产 digest、Pages dev 通道、Release fallback URL 与产物 SHA-256/bytes 一致，发布提交 CI / Pages / Platform Smoke 均 success。

## 发布内容

### 1. 宿主机挂载祖先逃逸（P1）

- Broker `assertUsableHostSource()` 现在对受保护系统路径和用户主目录下的凭据/配置路径同时执行相等、后代、祖先双向检查；`workspace` / `legacy` / `home` 三类挂载共用同一 `realpath` 后校验。
- 修复前只检查 source 位于受保护目录内部，挂载 `~/.config` 会把 `.config/she`、`.config/gcloud`、`.config/gh`、`.config/opencode` 一并暴露；现在 `~/.config`、`~/.local` 等父目录一律 fail closed。
- Companion 迁移计划采用与 broker 一致的预检，提前返回可操作错误，并在 UI/计划警告中说明只读挂载会暴露所选目录全部内容；名称相似路径（如 `~/.config2`）和正常叶子目录仍允许。

### 2. 附件累计配额与生命周期（P2）

- 新增全局与 per-connector 累计字节/文件配额；owner 上传计入全局，connector token 上传同时计入全局与自身配额。
- 配额检查与写入在同一 per-store 异步锁内串行完成，写入失败回滚 `.bin`；并发上传不能超过上限，也不留下半写文件。
- 未引用上传默认 TTL 7 天；仍被 durable Task 引用的附件保留并在过期扫查时刷新 TTL；周期 sweep 幂等清理过期文件、损坏 metadata、崩溃遗留孤儿 `.bin` 与临时文件。
- 新增 owner 诊断 `GET /v1/admin/attachments`，暴露 usage、限额、TTL 与上次清理结果。
- 新增配置：`SHE_ATTACHMENT_MAX_TOTAL_BYTES`、`SHE_ATTACHMENT_MAX_FILES`、`SHE_ATTACHMENT_MAX_CONNECTOR_BYTES`、`SHE_ATTACHMENT_MAX_CONNECTOR_FILES`、`SHE_ATTACHMENT_TTL_MS`、`SHE_ATTACHMENT_CLEANUP_INTERVAL_MS`。

### 3. 事件流资源上限与背压（P2）

- `/v1/events` 删除无界 `sentSequences` 与无限 `deliveryTail` 链，改为每连接有界去重窗口（默认 4096），且仅在 scope 过滤与动态授权通过后占用。
- replay 期间 live 事件进入有界 pending；live 投递使用条目/字节双上限队列（默认 1024 条 / 4 MiB）；`response.write()` 返回 false 时等待 `drain`，超时默认 15 秒。
- 慢消费者被主动断开并计入指标，不阻塞共享 poller 或健康连接；心跳在背压时停止堆积。
- 新增 owner 诊断 `GET /v1/admin/event-streams`。

### 4. model-proxy 连接级 DNS 校验与地址 pinning

- 签发/重绑时校验之外，HostModelProxy 在每次上游连接时重新检查 host 策略，并用受校验的 DNS 解析结果作为连接 lookup。
- 解析结果只要含私有/loopback/link-local/metadata 地址即 fail closed（默认 `allowPrivateHosts=false`）；连接固定到已校验 IP，同时保留上游 `Host` 与 TLS SNI/证书校验。
- 上游 3xx 响应按失败处理，不跟随重定向；保留既有 path/model/header/预算/SSE 边界。

### 5. 安全文档与 ADR 对齐

- 更新根目录 `SECURITY.md`（支持版本、挂载边界、附件配额/TTL、事件流上限、model-proxy DNS 策略）。
- 更新 ADR-0006 / ADR-0008 完成项与待验收项；解决 ADR-0003 重号：supervisor 更新 ADR 重编为 ADR-0009，旧路径保留兼容重定向，并新增 `docs/ADR-INDEX.md`。
- 移除 `docs/ARCHITECTURE.md` 中易失真的 `server.ts` 精确行数；新增 `docs/CODE-AUDIT-2026-12-25.md`。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.67-dev.1 core=0.4.64-dev.1
pnpm security:check                      ✓ release hygiene ok (1425 tracked files)
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 248 files / 1518 tests
pnpm pwa:build                           ✓
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.64-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.67-dev.1
runtime image manifest                   ✓ 9/10 present (qoder missing in local Docker)
release hygiene (tracked + generated)    ✓ 1566 files scanned
```

## 产物校验值

```text
sha256 core:      4ed6f6c0279a50ea8c7cb6b50e771e9c696ce2e421f8dc18f5594606619c7768
bytes core:       541221

sha256 companion: 396851032d5a410b95aa0ca37439841ad66d0957e2acb6faaad9ee65929b6a73
bytes companion:  3630082

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 34bbe774829826d7c9d09ded55058849721c243f5e1ef19a2d5d20d6aa7ee72b
bytes companion manifest:  1201

sha256 core manifest:      ae69cbd1c802ebee756776693114ba09412c15643af214d86a0c1b14eeb8bcde
bytes core manifest:       773

sha256 runtime images:     8c737a816b6088febf8acacb478605557597d8a56150b9516072c7eb00c0d222
bytes runtime images:      8585

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261225125734
source commit:     830285d55b82e61451df5981257deb05410e0e03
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

- 本地构建与校验完成：`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（248 files / 1518 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core bundle smoke、companion bundle verify、runtime image manifest 与 release hygiene（1568 files，含生成产物与发布说明）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.67-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.67-dev.1.md` 与 `DEV-RELEASE.md`；Release asset digest 与本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.64-dev.1` / `0.8.67-dev.1`（buildId `20261225125734`，source commit `830285d5`），在线 core/companion bundle、launcher 与其 SHA-256/bytes 均与下方校验值一致；
- GitHub Release fallback URL 已复核 core/companion manifest、bundle 与 launcher 的 SHA-256/bytes，与 Pages 产物一致；
- GitHub Actions：发布提交 `2b466a16` 的 CI run `51728457116`、Pages run `51728457112` 与 Platform Smoke run `51728457306`（`windows-latest` + `macos-latest`）均 success；
- 发布前去敏检查通过：tracked + generated release hygiene（1568 files）通过，发布说明与解压 bundle 文本未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。

## 兼容性与已知限制

- 不修改 gateway/companion/broker wire 契约、SQLite schema 或既有身份/权限语义。
- 附件配额与 TTL 默认提供硬上限；仍被 durable Task 引用的附件不会被清理。全量状态备份当前不复制附件 blob，需要单独备份 `SHE_ATTACHMENTS_ROOT`。
- 事件流慢消费者以断连处理，客户端重连应使用 cursor 或 tail；队列/去重/超时上限可按部署需要配置。
- model-proxy 的 DNS pinning 依赖 Node TLS 默认信任库；自定义私有 CA 需要额外配置。Windows/macOS Docker Desktop 真机验收仍待推进。
- core `0.4.64-dev.1` 随 dev 通道统一版本号并包含本次 control-plane/broker 与依赖修复。
