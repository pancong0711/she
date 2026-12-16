# SHE dev release 0.8.29-dev.1 / core 0.4.26-dev.1

> Channel: `dev`
> Companion: `0.8.29-dev.1`
> Core: `0.4.26-dev.1`
> 主题：Coordinator 切换刷新、协作会话轮换与服务器安装文档

## 发布内容

本版在 0.8.28 第一阶段权限收敛基础上，补齐 Coordinator 切换后的运行时上下文刷新，
并整理服务器安装与 SSH 访问文档。

### Coordinator 切换与消息目标刷新

- Coordinator 切换/清除时递增 `AgentGroup.coordinatorEpoch`（SQLite v26），并写入审计事件；
- 切换前检查活跃 Team 任务、活跃 Agent turn 与 busy AgentSession，存在则拒绝切换；
- 切换时把该 Team Topic 下现有成员协作 AgentSession 标记为 stale（`teamRoleStale:<teamId>`）；
  - 旧会话 transcript 保留用于历史与审计；
  - 下一次任务或 mailbox 投递不复用旧会话，而是懒创建新 AgentSession；
- `team_send_message` 新增 `recipient: { "kind": "coordinator" }`，由 SHE 服务端实时解析当前 Coordinator；
- Worker 不再需要记住或复用旧 Coordinator 的 agent ID；
- 旧 Coordinator 消息线程回复 fail-closed，返回明确的 “Coordinator changed since message …” 错误；
- Task / mailbox prompt 注入当前 Team 角色与当前 Coordinator，并提示 Worker 使用动态 coordinator 目标；
- Mailbox 投递遇到 stale session 时自动创建新 SHE/runtime session 并绑定后续消息。

### 安装与部署文档

- 新增 `docs/SERVER-LAN-DEPLOYMENT.md`：局域网 Linux 服务器从零安装 SHE 的完整流程，
  包括专用普通用户、Node.js、rootless Docker、systemd user service 常驻、SSH 隧道打开 PWA 与排查；
- `README.md` 与 `docs/DOCKER-INSTALL.md` 增加服务器 LAN 部署与 SSH PWA 指南入口；
- 关联文档：`docs/HEADLESS-PERSISTENCE.md`、`docs/AUTOSTART.md`、`docs/STORAGE-AND-UNINSTALL.md`。

### 规划与任务

- 新增 `docs/20261216-任务-Coordinator切换与会话轮换.md`；
- 更新 `docs/FLAT-TEAM-DYNAMIC-COORDINATOR.md` 与 `docs/20261216-规划-人机小团队后续阶段与发布边界.md`；
- 新增 M10 后续阶段说明与服务器安装文档入口。

## 预期结果

升级 Companion + Core 并重启后：

- 在 Teams 页切换 Coordinator 后，旧 Coordinator 立即失去协调工具权限，新 Coordinator 立即生效；
- 存在活跃任务/turn 时切换会得到明确冲突错误，不会与执行中的工作竞态；
- Worker 使用 `recipient: { kind: "coordinator" }` 可以始终发给当前 Coordinator；
- 旧 Coordinator 线程回复被拒绝，避免误发给已降级的 Agent；
- 下一次任务或 mailbox 投递会为受影响 Agent 自动创建新 AgentSession，并注入新角色/Coordinator 上下文；
- 旧会话历史仍可读取，Sandbox 不重建；
- 服务器安装文档可从 README / Docker 安装文档直接进入。

## 验证

```text
pnpm typecheck               ✓
pnpm test                    ✓ 183 files / 907 tests
pnpm pwa:build               ✓ (vue-tsc + vite build)
pnpm security:check          ✓
pnpm release:check-versions  ✓
build-dev-release.sh         ✓ (core smoke + companion bundle + PWA build)
```

## 产物校验值

```text
sha256 core:      529192961518f587f20df747cef35b2dccae0803b7f58ec1e7a1dc893d43e5e7
bytes core:       358238

sha256 companion: ccce9fe70e7d35b4c0c75afcb44e6c6238cbb67e0bc2858329ca5a17ad806689
bytes companion:  1745968

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261216215456
source commit:    673c09f8683310c8edc88c9eaeca6b6950d1e84a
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

服务器安装指南：

```text
docs/SERVER-LAN-DEPLOYMENT.md
```

## 兼容性

- SQLite schema 升至 v26：仅新增可空列 `agent_groups.coordinator_epoch`，启动自动迁移；
- 旧 AgentSession 不删除、不改写 transcript；切换后通过 metadata 标记 stale；
- Team MCP 的 `team_send_message.recipient` 新增可选 kind `coordinator`，旧 `agent` / `workers` 保持兼容；
- 不改变 Gateway / Agent / Sandbox 协议版本号；
- 不改变 Coordinator 身份字段与上一版权限模型；
- 本版仍未包含审核 4.1 P0、Coordinator-first 审批流与 Fleet 生命周期。

## 发布状态

- GitHub fixed Release `dev` assets 已上传并覆盖最新 manifests、core/companion bundle、
  launcher 与 `DEV-RELEASE-0.8.29-dev.1.md`；Release 标题与正文已更新；
- Pages dev 通道部署成功；
- Pages workflow run：`49813260254`（success，publish commit `dcbf267`）；
- CI workflow run：`49813260240`（success，Node 22 / Node 24）；
- 已在线下载 core / companion / launcher 并复核 SHA-256 与 manifests 一致：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
- 远端 `main` 与 `dev` tag 将指向最终发布验证 commit。
