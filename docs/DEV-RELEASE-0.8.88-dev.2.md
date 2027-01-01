# SHE dev release 0.8.88-dev.2 / core 0.4.85-dev.2

> Channel: `dev`
> Companion: `0.8.88-dev.2`
> Core: `0.4.85-dev.2`
> 主题：PWA Workspace/Topic/Tag 概念收敛与 Chat 新建项目入口修复
> 状态：已发布并完成 GitHub Release `dev` 资产与 Pages dev 在线 manifest/bundle/launcher 复核；CI、Pages 与 Platform Smoke 均 success。

## 发布内容

本版本建立在 `0.8.88-dev.1` 基础上，合入 PWA 概念收敛 worker patch，并修复代码审核发现的首个项目创建回归。

### 1. PWA Workspace/Topic/Tag 显示概念收敛

- 导航文案统一：
  - `Topics` → `标签`；
  - `Workspaces` → `共享区与授权`。
- Chat 顶部改为“项目/分组”加可选“标签”：
  - 不再向用户暴露 `Workspace` / `Topic` / `session` 等内部实现术语；
  - 明确“标签仅用于归类和检索，不影响执行与文件”；
  - 会话条与操作按钮统一使用“项目会话 / 新建会话 / 新建标签”。
- Topics 页面改为“标签”管理：
  - 页面标题、创建/编辑按钮、搜索、状态提示与表头统一为标签语义；
  - 旧 conversation 绑定、preferred session 与 Agent 会话管理折叠进“高级：会话绑定与 Agent 会话管理”区域，不再占据主视觉。

### 2. 修复：保留 Chat 内新建项目能力

代码审核发现 worker patch 移除了 Chat 内唯一的新建 Workspace 入口；在全新安装或没有任何 Workspace 时，用户将无法在 PWA 创建首个项目并提交任务。

- 新增 `apps/pwa/src/project-scope.ts` 领域适配层：界面使用“项目/分组”概念，内部仍调用既有 `POST /v1/workspaces`；
- Chat 恢复“＋ 新建项目”入口与内联表单，创建后自动选中、刷新会话，并在无项目时显示引导文案；
- 保持用户界面不出现 `Workspace` 术语，且不改变控制面 API、协议或数据库结构。

### 3. 继承自 0.8.88-dev.1

- companion 管理的宿主侧 `dws-cli` 安装/更新（固定 `dingtalk-workspace-cli@1.0.74`）；
- Sandbox Agent 镜像入口精简为四个常用项，其余 recipe 收进可滚动“更多 Agent 镜像”菜单；
- `dws` 与 Codex sandbox 边界不变：钉钉 Stream / 凭据 / bridge 留在宿主，sandbox 直接运行 `codex-acp`。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.88-dev.2 core=0.4.85-dev.2
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 265 files / 1686 tests
pnpm pwa:build                           ✓
pnpm security:check                      ✓ release hygiene ok: 1499 files scanned
bash scripts/build-dev-release.sh artifacts/dev-build-0.8.88-dev.2  ✓
core bundle smoke                        ✓ 0.4.85-dev.2 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.88-dev.2
runtime image manifest                   ✓ 10/10 present
```

补充核对：

- 生成产物 release hygiene：`1649 files scanned`（tracked + build 产物 + staged 发布目录）；
- 内置 PWA 构建产物确认包含“项目 / 分组”“＋ 新建项目”“新项目名称”“标签仅用于归类和检索，不影响执行与文件。”；
- companion bundle 确认 `VERSION=0.8.88-dev.2`，包含 `scripts/dws-she-bridge.mjs` 与内嵌 connector 0.31.2 三项资产（`feishu4dsh`、`@she/client`、`@she/protocol`）；
- 本机无 Chrome/Chromium，未在本地执行 `pnpm e2e:pwa-layout`；由 GitHub Actions CI 执行完整 PWA layout smoke。

## 产物校验值

```text
sha256 core:                    57a9a4d0b9dbe24769498e9683ee5485e7637241bb2bdf10347aa18f8c18ca7d
bytes core:                     568114

sha256 companion:               52b23dc984fd344beb27de955c94f880c0b04ea6fabf2e2d931a06fc654509d2
bytes companion:                1631102

sha256 launcher:                7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:                 37987

sha256 companion manifest:      d3ed26a2ca723765d074005770fc7da44ac5c4ab2fff57f01e101f6b435bd5b4
bytes companion manifest:       1201

sha256 core manifest:           ee8455e285f4c9460f381bd5524b3c1fd59add97302d4afc98bc69a2074c290a
bytes core manifest:            773

sha256 runtime images:         96cbbc3abc90873d36ede0308757936174d46d21908e2bc84da347234369c215
bytes runtime images:           9115

sha256 install-companion.sh:    0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
bytes install-companion.sh:     3455

sha256 install-companion.ps1:   e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75
bytes install-companion.ps1:    2776

buildId:            20270101083037
source commit:      72a782f530aae8a0aa63424b5c3251597614d656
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

- 本地构建与门禁通过：版本一致性、tracked release hygiene（1499 files）、第三方 notices、typecheck、PWA build、完整测试（265 files / 1686 tests）、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与 staged release hygiene（1509 files）均通过；tracked + generated + staged 最终 hygiene 为 1649 files scanned。
- 重建 bundle 的 source commit 为 `72a782f530aae8a0aa63424b5c3251597614d656`；发布 manifests 提交为 `96027edc`。
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.88-dev.2`（prerelease，target `main`），上传并覆盖 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.88-dev.2.md` 与 `DEV-RELEASE.md` 共 10 个当前资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致。
- Pages dev 在线复核通过：`/dev/companion-release-manifest.json` 与 `/dev/core-release-manifest.json` 返回 `0.8.88-dev.2` / `0.4.85-dev.2`（buildId `20270101083037`，source commit `72a782f5`），与仓库内 manifests 完全一致；在线下载的 companion bundle、core bundle 与 launcher SHA-256/bytes 均与 manifest 一致；在线解压 companion bundle 确认 `VERSION=0.8.88-dev.2`、包含 `dws-cli-install`、`DWS_NO_SKILLS`、`scripts/dws-she-bridge.mjs`、内嵌 connector 0.31.2 三项资产，并包含 PWA“项目 / 分组”“＋ 新建项目”“新项目名称”“标签仅用于归类和检索，不影响执行与文件。”构建产物。
- GitHub Actions（manifests 提交 `96027edc`）：CI run `53062926389` success（Node 22 通过；Node 24 首轮 PWA layout smoke 的本地 mock server 出现 `ECONNREFUSED` 偶发失败，重跑失败 job 后通过）、Pages run `53062926333` success、Platform Smoke run `53062926450`（Windows + macOS）success。
- 发布前与发布后已完成去敏检查：tracked / generated+staged / staged release hygiene（1499 / 1649 / 1509 files）未发现真实凭据或开发者本地绝对路径。
- 真实钉钉机器人凭据 + 真实 dws Stream + 真实 Codex sandbox 的端到端联调仍需在真实环境完成；本版未改动该链路。
