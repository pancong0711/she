# SHE dev release 0.8.88-dev.1 / core 0.4.85-dev.1

> Channel: `dev`
> Companion: `0.8.88-dev.1`
> Core: `0.4.85-dev.1`
> 主题：宿主侧 dws-cli 一键安装 + Sandbox Agent 镜像选择精简
> 状态：已发布并完成 GitHub Release `dev` 资产与 Pages dev 在线 manifest/bundle/launcher 复核；CI、Pages 与 Platform Smoke 均 success。

## 发布内容

本版本建立在已发布的 `0.8.87-dev.1` 之上，聚焦两件事：

1. 把 `dws-cli` 安装从“用户手工 npm install”改成 companion 管理的宿主侧一键安装/更新；
2. 清理 PWA Sandbox Agent 镜像入口，只直接展示常用运行时，其余收进可滚轮下拉菜单。

### 1. 宿主侧 dws-cli 一键安装

- 新增 companion job `dws-cli-install`，由 PWA Gateway 的“安装/更新 dws CLI”按钮触发：
  - 固定安装 `dingtalk-workspace-cli@1.0.74` 到 `<SHE_HOME>/tools/dws/1.0.74`；
  - 用户目录安装，不执行 sudo，不进入 sandbox，不读取或写入机器人 secret / Connector env；
  - 安装后写入 0600 `current.json` 运行时标记；
  - 安装时设置 `DWS_NO_SKILLS=1`，跳过上游 postinstall 向各类 Agent Skills 目录写入的副作用；
  - npm 12 环境自动检测并追加 `--allow-scripts=dingtalk-workspace-cli`，确保平台二进制完成解压；
  - 安装完成后重启当前运行中的 companion-managed Connector，使新二进制立即生效。
- dws 可执行文件解析顺序更新为：
  1. Connector 显式 `command`
  2. `SHE_DWS_BINARY`
  3. companion 受管安装（`<SHE_HOME>/tools/dws/current.json`）
  4. `PATH` 中的 `dws`
  5. `~/.local/bin/dws`
- `/api/dws/status` 增加 `targetVersion` / `installRoot` / `managed` / `needsUpdate`，PWA Gateway 展示当前版本、目标版本、安装目录与是否 companion 受管。
- 完全离线或自管版本仍可通过 `connector.command` 或 `SHE_DWS_BINARY` 覆盖。

### 2. Sandbox Agent 镜像入口精简

- Sandboxes 创建页与 Sandbox 工具面板只直接展示四个常用 Agent 镜像：
  - `opencode`
  - `dsh-minimal`（`dsh-acp-minimal`）
  - `dsh-standard`（`dsh-acp`）
  - `codex`（`codex-acp`）
- 其余已审核 recipe（Qwen、Kimi、MCode、Claude Code、dsh headless、Hermes、Pi、ZCode 等）收进“更多 Agent 镜像（N）”下拉菜单；菜单固定最大高度并启用纵向滚动，不直接铺开全部运行时。
- “系统镜像（不预装 Agent）”保留为独立入口。

### 3. DWS 与 Codex sandbox 边界

- `dws-cli`、钉钉 Stream、机器人凭据、connector token 与 `dws-she-bridge` 全部运行在宿主侧；
- sandbox 侧直接使用普通 `codex-acp`（UI 显示为 `codex`）即可，不新增 `dws-codex` 专用镜像、launcher 或构建脚本；
- 多轮上下文、`/session`、`/compact`、模型代理和权限继续全部由 SHE 管理。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.88-dev.1 core=0.4.85-dev.1
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 265 files / 1685 tests
pnpm pwa:build                           ✓
pnpm security:check                      ✓ release hygiene ok: 1497 files scanned
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.85-dev.1 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.88-dev.1
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1652 files scanned
```

补充验证：

- 在临时 `SHE_HOME` 下启动 companion 并实际执行 `dws-cli-install` job：
  - job `exitCode=0`；
  - `/api/dws/status` 返回 `installed=true`、`version=1.0.74`、`targetVersion=1.0.74`、`managed=true`、`needsUpdate=false`；
  - `<SHE_HOME>/tools/dws/current.json` 为 0600，包含 `packageName=dingtalk-workspace-cli`、`version=1.0.74`、`reportedVersion=1.0.74`；
  - 实际安装的 `dws --version` 输出包含 `v1.0.74`。
- companion bundle 内容核对：
  - `VERSION=0.8.88-dev.1`；
  - `apps/companion/server.mjs` 包含 `dws-cli-install` 与 `DWS_NO_SKILLS`；
  - `apps/companion/dws-connector.mjs` 包含受管安装解析；
  - 包含 `scripts/dws-she-bridge.mjs` 与内嵌 feishu4dsh connector 0.31.2 资产；
  - PWA 构建产物包含“更多 Agent 镜像”滚动下拉与“安装/更新 dws CLI”入口。
- 新增/扩展测试：
  - `apps/companion/tests/dws-connector.spec.ts`：受管安装解析优先级、目标版本与 managed 状态；
  - `apps/companion/tests/dws-connector-server.spec.ts`：job 安装、`current.json`、`DWS_NO_SKILLS=1`、`--allow-scripts`、`/api/dws/status`；
  - `apps/pwa/tests/agent-recipe-picker.spec.ts`：四个直接展示项与其余 recipe 分组；
  - `apps/pwa/tests/layout-guards.spec.ts`：下拉菜单可滚轮滚动与不再直接平铺全部 recipe。

## 产物校验值

```text
sha256 core:                    14d9b137c9072176a575c548701b27832f452637989fd3334dae97a528f4562c
bytes core:                     568103

sha256 companion:               2cf50632c57bf456206230249296635fa9ca9f1eaa4604cd760b6947f5681808
bytes companion:                6387731

sha256 launcher:                7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:                 37987

sha256 companion manifest:      87962c9a058502641f85a83088b05c466dc570c2645c117bda4c002f78fd792a
bytes companion manifest:       1201

sha256 core manifest:           035b6ef61cdb7b640e52c779c3862de10cfe4cd444b44d2aa558fae782f2f94a
bytes core manifest:            773

sha256 runtime images:          dd939c193b67f77bd450f881fe18b99ed049816291caba2aef4b27730e66d706
bytes runtime images:           9115

sha256 install-companion.sh:    0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
bytes install-companion.sh:     3455

sha256 install-companion.ps1:   e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75
bytes install-companion.ps1:    2776

buildId:            20270101000214
source commit:      d8b82e23aa7c711a18b368aa89ab7782a3ca29a3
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

- 本地构建与门禁通过：版本一致性、tracked release hygiene（1497 files）、第三方 notices、typecheck、PWA build、完整测试（265 files / 1685 tests）、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与生成产物 release hygiene（1652 files）均通过。
- 重建 bundle 的 source commit 为 `d8b82e23aa7c711a18b368aa89ab7782a3ca29a3`（包含已并入 main 的 PWA Workspace/Topic/Tag 概念收敛提交）；发布 manifests 提交为 `88a5cc58db4de06884a841f0a0c7fb539dc59dc1`。
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.88-dev.1`（prerelease，target `main`），上传并覆盖 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.88-dev.1.md` 与 `DEV-RELEASE.md` 共 10 个当前资产；Release asset size 与 SHA-256 digest 和本地 staging 逐一一致。
- Pages dev 在线复核通过：`/dev/companion-release-manifest.json` 与 `/dev/core-release-manifest.json` 返回 `0.8.88-dev.1` / `0.4.85-dev.1`（buildId `20270101000214`，source commit `d8b82e23`）；在线下载的 companion bundle、core bundle 与 launcher SHA-256/bytes 均与 manifest 一致；在线解压 companion bundle 确认 `VERSION=0.8.88-dev.1`、包含 `dws-cli-install`、`DWS_NO_SKILLS`、`scripts/dws-she-bridge.mjs`、内嵌 connector 0.31.2 资产，并包含 PWA“更多 Agent 镜像”与“安装/更新 dws CLI”构建产物。
- GitHub Actions（manifests 提交 `88a5cc58`）：CI run `52996118600` success、Pages run `52996118678` success、Platform Smoke run `52996118632`（Windows + macOS）success。
- 发布前与发布后已完成去敏检查：tracked + generated release hygiene（1497 / 1652 files）未发现真实凭据、租户 ID、附件 ID 或开发者本地绝对路径。
- 真实钉钉机器人凭据 + 真实 dws Stream + 真实 Codex sandbox 的端到端联调仍需在真实环境完成。
