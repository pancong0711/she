# SHE dev release 0.8.62-dev.1 / core 0.4.59-dev.1

> Channel: `dev`
> Companion: `0.8.62-dev.1`
> Core: `0.4.59-dev.1`
> 主题：共享文件夹路径解析、PWA 多选授权与 Sandbox-Agent 工作区权限对齐
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke（Windows + macOS）/ Pages workflow 均通过。

## 发布内容

### 1. 共享文件夹真实挂载路径解析

- Team context 构建时读取 broker 权威 shared-workspace 视图，解析每个 Agent 实际挂载的 `/shared/<resourceId>`，不再用 `agentId` 哈希路径猜测。
- Coordinator 的自身目录、成员列表中的 Worker 目录、Worker 看到的 Coordinator 目录与任务目录统一基于实际挂载路径生成。
- 实际共享目录为只读绑定时，prompt 会输出只读提示，避免误报 `(read-write)`。
- 已有共享文件夹和文件不需要重建或迁移；只有后续修改挂载权限时才按需重建 sandbox 容器，共享目录本身保持不动。

### 2. PWA 共享工作区授权交互

- 共享区绑定 Agent 改为复选框多选：ro 可同时选择多个 Agent，rw 按 broker 单 writer 约束限制为一个。
- personal folder 的 share2x 只读共享支持一次选择多个目标 Agent，部分失败时保留成功结果并展示失败原因。
- Team 同步入口明确为一键准备/复用全部 Agent 个人共享区：本人 rw，Team 其他成员（含当前 Coordinator）ro；重复执行幂等，不删除、不重建已有目录和文件。

### 3. Sandbox-Agent 内部权限对齐

- DSH ACP overlay 的 `additionalWritableRoots` 增加 `/shared`（保留 `/outbox`）；DSH worker 镜像预建 `/shared`，避免无共享挂载时校验失败；legacy headless command runtime 通过 `--add-dir` 仅追加实际 rw 挂载的共享路径。
- OpenCode 在 `external_directory` 全局 deny 之后显式允许 `/shared`、`/outbox`、`/inbox` 的文件工具访问，其他容器外部路径继续拒绝。
- Claude Code、Codex、Kimi、Qwen、MCode 的 ACP backend 新增 workspace additional-directories 支持：Session 创建/恢复时自动下发容器内实际存在的 `/shared`、`/outbox`、`/inbox`。
- 容器只读 rootfs、capability drop、no-new-privileges 与 Docker ro 挂载保持不变；Agent harness 的内部放行不绕过挂载级只读约束。

### 4. 文档

- `docs/SANDBOX-BROKER.md` 增加 Sandbox-Agent 内部权限约定。
- `docs/OPENCODE-ADAPTER.md` 更新 `external_directory` 放行说明。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.62-dev.1 core=0.4.59-dev.1
pnpm security:check                      ✓ release hygiene ok: 1380 files scanned
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 234 个测试文件 / 1351 个测试
pnpm pwa:build                           ✓
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.59-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.62-dev.1
release hygiene (tracked + generated)    ✓ 1514 files scanned
```

## 产物校验值

```text
sha256 core:      51c61018a06f1d3980af76698e4eee57192701152a7407a047cc37509562f33f
bytes core:       483417

sha256 companion: 1a7e666cb38a597f820c6f6f8a3c7b926a499b1f4e800ac3a8c60f03f5f94d71
bytes companion:  1877252

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 91d269fe0a60e9df288bf88f98e54edeed894a96faa60d677815cdd6a62839c0
bytes companion manifest:  1201

sha256 core manifest:      a1d8fe6c0bd98aa4aed685af57445cc1bf8dcc89566cc61e551dc7423642255b
bytes core manifest:       773

sha256 runtime images:     4b81f84cec6409e4125c3c2663210a640b8b8059736f6ebd8be210e1f0fd38e1
bytes runtime images:      8585

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261223213651
source commit:     9a2e63934df616196ec37533fafc864ce1bfe1f5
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

- 本地构建与校验完成：core/companion bundle smoke、companion bundle verify、PWA build、`pnpm typecheck`、`pnpm test`（234 files / 1351 tests）、notices、security 与 release hygiene（1514 files）通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.62-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.62-dev.1.md` 与 `DEV-RELEASE.md`；Release asset digest 与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.59-dev.1` / `0.8.62-dev.1`（buildId `20261223213651`，source commit `9a2e639`），在线 core/companion bundle 与 launcher SHA-256 及 bytes 均与下方校验值一致；
- GitHub Release fallback URL 已复核 core/companion manifest、bundle 与 launcher 的 SHA-256/bytes；
- GitHub Actions：发布提交 `16acf54` 的 CI run `51345992395` 与 Pages run `51345992230` success；最终验证提交 `63939d9` 的 CI run `51349225766`（Node 22 直接通过；Node 24 首轮 PWA layout smoke 遇到 headless Chrome `ECONNREFUSED`，重跑失败 job 后通过）、Pages run `51349225776` 与 Platform Smoke run `51349225769`（`windows-latest` + `macos-latest`）均 success；
- 本次发布已完成去敏检查：tracked + generated release hygiene（1514 files）通过；发布说明与两个解压 bundle 文本未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。

## 兼容性与已知限制

- 不新增 SQLite schema 或协议破坏性变更；已有共享文件夹、绑定和文件保持不变。
- DSH 与 ACP sidecar 的权限相关修复打包在 worker 镜像内，需重建对应 worker 镜像并重建 sandbox 后生效。
- Codex 保持内置 Auto review/Guardian 与 `review_model`；其他 runtime 的 LLM/分类器自动审查能力不同，SHE 不默认强制开启。
- ro 共享目录仍由 Docker 内核挂载强制只读，Agent 不能写其他成员或只读共享区。
