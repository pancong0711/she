# SHE dev release 0.8.28-dev.1 / core 0.4.25-dev.1

> Channel: `dev`
> Companion: `0.8.28-dev.1`
> Core: `0.4.25-dev.1`
> 主题：AgentRole 收敛与 Team Coordinator 权限统一（第一阶段）

## 发布内容

本版完成人机小团队第一阶段权限收敛：Agent 能力与 Team 当前角色彻底拆分，
Team Coordinator 改为 TeamGroup 唯一字段，Worker 隔离补全，并整理后续阶段路线。

- **Team Coordinator 单一权威**：新增 `AgentGroup.coordinatorAgentId`（SQLite v25）；
  Team 同一时间只有一个当前 Coordinator，其余成员一律按 Worker 处理；
- **AgentRole 退出新流程**：PWA 新建 Sandbox 不再选择静态 `agentRole`；
  `teamToolsPolicy`（none / worker / coordinator）成为唯一 Team 能力配置；
  新 Sandbox 未显式配置时 broker 默认固化为 `worker`；
- **能力判定收紧**：`coordinator-capable = canCoordinate && teamTools=full`，
  避免单字段假绿；`agentRole` 仅保留给无 capability profile 的旧数据兼容；
- **统一权限来源**：`CoordinationService`、`TeamToolService`、`FederationService`、
  Group Backup、Gateway 命令视图、入口路由与 Task prompt context 统一解析
  Team Coordinator，不再按 `agentRole=secretary` 查找 leader；
- **Team 管理接口**：新增 `PUT/DELETE /v1/agent-groups/:groupId/coordinator`；
  首个 coordinator-capable 成员加入 Team 后自动成为初始 Coordinator；
  存在活跃委派子任务时阻止切换/清除；
- **Task 级 coordinator 去授权化**：根任务不再默认把执行者写入
  `coordinatorAgentId`；Task 级字段仅作审计，不再授予协调资格；
- **执行 LeadGrant 限制**：`permissions`、`maxDelegationDepth`、`maxFanout`
  进入实际执行路径；授权过期时动作 fail-closed；
- **Worker 隔离**：Worker prompt context 只注入自身、当前 Coordinator 与当前任务；
  `team_context` 对 Worker 隐藏成员数量与 Federation peers；完整成员列表仅给
  Coordinator；
- **PWA 收敛**：Sandboxes 移除 `agentRole` 表单/展示；Teams 页改为读取/切换
  `coordinatorAgentId`，区分 Coordinator / Worker（可晋升）/ Worker-only；
  Gateway 页只读展示当前 Coordinator。

## 规划内容

- 任务单：`docs/20261216-任务-AgentRole收敛与Team协调权限统一.md`
- 后续阶段路线：`docs/20261216-规划-人机小团队后续阶段与发布边界.md`
- `docs/TASKS.md` 新增 M10：执行链路 P0、Coordinator-first 审批流、Agent 生命周期
  Fleet、安全与发布硬化；
- 审核 4.2（权限双事实来源）与 4.4（Worker prompt 泄露成员名单）已记录处理；
  4.1 P0、4.3、4.5、4.6、4.8、4.9 仍为后续项。

## 预期结果

升级 Companion + Core 并重启后：

- Teams 页只有一个当前 Coordinator；切换后协调工具权限立即随 Coordinator 改变；
- Worker 无法列成员、联系其他 Worker、委派任务，也无法从 task 级
  `coordinatorAgentId` 获得协调权；
- Owner 直派 Worker 的根任务仍保持叶子任务语义；
- Sandbox 创建表单不再出现静态 Agent 角色选择；
- Worker 的 Team prompt 中不再出现完整成员名单与模型配置；
- Gateway 页只读显示当前 Team Coordinator，且与 Teams 设置一致。

## 验证

```text
pnpm typecheck               ✓
pnpm test                    ✓ 182 files / 897 tests
pnpm pwa:build               ✓ (vue-tsc + vite build)
pnpm security:check          ✓
pnpm release:check-versions  ✓
build-dev-release.sh         ✓ (core smoke + companion bundle + PWA build)
```

说明：本版未重新执行真实 Docker 多 Agent E2E；审核 4.1 P0 仍待后续修复，
因此本 dev 版本可用于权限模型验证与单 Agent 试用，不宣称真实多 Agent
“委派→执行→报告回传”闭环已生产可用。

## 产物校验值

```text
sha256 core:      b1fa394492f8066fa2d57b833273ea31dc2c4f1d84874af09e77d40d41d590b3
bytes core:       355990

sha256 companion: b8cecfd64c751fa56104577b902c9f3f108c981a8b1e9d6caed84542b4dd925a
bytes companion:  1745646

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261216211133
source commit:    1c8969f0a9be925136cc8eec756535ac76094604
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

## 兼容性

- SQLite schema 升至 v25：仅新增可空列 `agent_groups.coordinator_agent_id` 与索引，
  启动自动迁移；旧数据由 active TeamLeadGrant / legacy Secretary 回填；
- `SandboxSpec.agentRole`、`AgentInstanceView.agentRole` 保留为 deprecated 兼容字段，
  不再参与新权限判定；
- `teamToolsPolicy` 字段值与协议不变；新 Sandbox 缺省值在 broker 固化为 `worker`；
- 新增可选协议类型 `TeamCoordinatorView`、`SetAgentGroupCoordinatorRequest` 与
  `AgentGroupView.coordinatorAgentId`，不改变现有 Gateway/Agent/Sandbox 协议版本；
- Team-scoped `TeamLeadGrant` 保留兼容，但不再表达 Coordinator 身份；
- 本版不包含 Coordinator-first 审批流、Fleet 视图、pause/interrupt 与 TaskRunner
  metadata P0 修复。

## 发布状态

- GitHub fixed Release `dev` assets 已上传并覆盖最新 manifests、core/companion bundle、
  launcher 与 `DEV-RELEASE-0.8.28-dev.1.md`；Release 标题与正文已更新；
- Pages dev 通道部署成功；
- Pages workflow run：`49804878657`（success，publish commit `fc59aae`）；
- CI workflow run：`49804878547`（success，Node 22 / Node 24）；
- 已在线下载 core / companion / launcher 并复核 SHA-256 与 manifests 一致：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
- 远端 `main` 与 `dev` tag 将指向最终发布验证 commit。
