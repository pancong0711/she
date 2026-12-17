# SHE dev release 0.8.33-dev.1 / core 0.4.30-dev.1

> Channel: `dev`
> Companion: `0.8.33-dev.1`
> Core: `0.4.30-dev.1`
> 主题：Team 托管 Sandbox Agent 快捷创建、首 Agent 默认 Coordinator、显式 Coordinator 权限与单 Team 归属收敛
> 状态：已构建并通过发布卫生扫描；发布验证见文末

## 发布内容

本版把 Teams 从“先手工建 Agent/Sandbox、再加入 Team”推进到 Team-first：
Teams 页可直接创建受控 Sandbox Agent，每个 Agent 独立运行在一个 sandbox 中，
首个具备协调能力的 Agent 默认成为 active Coordinator；同时收敛 Coordinator 授权、
单 Team 归属和切换/委派竞态。

### Team 托管 Sandbox Agent

- Teams 页新增 **快速创建 Sandbox Agent** 面板，仅暴露已审核的 host-mediated Team MCP recipe：
  - `dsh-acp`
  - `dsh-acp-minimal`
  - `kimi-acp-no-subagent`
  - `mcode-acp`
  - `mcode-acp-no-subagent`
  - `qwen-code-0`
  - `opencode`
- 快捷表单只要求：名称、Runtime 模板、能力上限（Coordinator-capable / Worker-only）、
  Model Access Provider Route 与是否设为 Coordinator；镜像、启动命令、网络和资源由 SHE 自动处理。
- 有可用 Provider Route 时默认使用 `model-proxy`，Provider key 不进入 sandbox；镜像缺失时自动调用
  companion `agent-image-build` 构建并校验预装镜像。
- 新增控制面编排服务 `TeamAgentProvisioningService` 与
  `POST /v1/agent-groups/:groupId/agents`：
  1. 校验 Team 与 sandbox spec；
  2. 写入 `she.team.groupId` / `she.team.managed` label 并创建 sandbox；
  3. 刷新探测 Agent 健康，等待 `enabled && healthy && canExecute`；
  4. 加入 Team 成员；
  5. 可选设置 active Coordinator；
  6. 任一步失败逆序回滚成员与 sandbox（保留数据目录）。
- Sandboxes 页保留完整高级创建能力，并显示 team-managed 归属；Agents 页显示所属 Team 与
  Coordinator / Worker 角色。

### Coordinator 权限与安全收敛

- 首个 Coordinator-capable Agent 默认成为 active Coordinator；worker-only Agent 不会被设为 Coordinator，
  Teams 页对无 Coordinator / Coordinator 不可用 / 能力失效显示阻塞提示和创建/指定 CTA。
- 新增 `TeamMutationLock`：按 TeamGroup 串行化 `setTeamCoordinator` / `clearTeamCoordinator` /
  `autoAssignCoordinator` / `reconcileCoordinator` 与 `TeamToolService.delegateTask`，收紧同进程内
  “切换 Coordinator 与委派任务”竞态。
- `reconcileCoordinator` 清理失效 Coordinator 后不再静默晋升；显式清除或移除后必须由 Owner 重新选择。
- Team-scope `TeamLeadGrantService.create()` / `revoke()` 统一复用 Coordinator 变更/清理路径，
  确保活跃任务检查、epoch 递增、旧 grant 撤销与会话轮换不可绕过。
- 首次 Coordinator 分配物化显式默认 `TeamLeadGrant`（全权限、depth=1、fanout=3）；首次显式 scoped grant
  创建可替换默认 grant，非默认 grant 仍禁止静默覆盖。
- 同一 Agent 最多加入一个 TeamGroup（仍允许同时属于一个 WorkerGroup 调度池），阻断跨 Team 工具上下文
  confused-deputy；`makeCoordinator` 仅对 TeamGroup 生效。
- Coordinator 能力回退收紧：无 `capabilityProfile` 时只有显式 `agentRole='secretary'` 才被视为
  coordinator-capable；无 `teamToolsPolicy` 的 legacy sandbox 默认收敛为 worker-scoped Team 工具。
- PWA 删除 team-managed sandbox 后按 label 自动尝试移除 Team 成员；存在活跃委派任务而清理失败时保留告警，
  团队状态继续 fail-closed。

### 协议与 API

- `AddAgentGroupMemberRequest.makeCoordinator?: boolean`
- `CreateTeamAgentRequest` / `TeamAgentCreateResultView`
- `POST /v1/agent-groups/:groupId/agents`

## 预期结果

升级 Companion + Core 并重启后：

- Teams → Agents 可直接用受控 recipe 创建独立 sandbox Agent，并自动加入当前 Team；
- 首个 Coordinator-capable Agent 默认成为 Coordinator；若只创建 worker-only Agent，页面明确提示缺少 Coordinator；
- 显式清除 Coordinator 后再次添加成员不会被静默晋升；
- 一个 Agent 无法加入第二个 TeamGroup；Workers 仍可加入 WorkerGroup 调度池；
- Sandboxes 页删除 team-managed sandbox 后会尝试清理 Team 成员关系；
- Agents 页可以直接看到 Agent 所属 Team 与当前 Coordinator / Worker 角色。

## 验证

```text
pnpm typecheck               ✓
pnpm test                    ✓ 200 files / 1000 tests
pnpm pwa:build               ✓
pnpm notices:check           ✓
pnpm security:check          ✓
pnpm release:check-versions  ✓ companion=0.8.33-dev.1 core=0.4.30-dev.1
build-dev-release.sh         ✓ core smoke + companion bundle + PWA build + hygiene 1334 files
git diff --check             ✓
```

本轮变更集中在 control-plane 领域授权、Team Agent 编排与 PWA；未修改 runtime sidecar/镜像协议，
因此未重复构建 Docker worker 镜像或重跑完整 Docker E2E 矩阵。

## 产物校验值

```text
sha256 core:      24d8c6b4ee185853d184c9d1926af2d7c4be59c88497bee90cf934c36da3a81e
bytes core:       381086

sha256 companion: d3ac00cc3a41c5298ff8ec329baf23cbad6d23150a1d81d449ec265c012476a9
bytes companion:  1859668

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261217190722
source commit:    0de1159839c6f7734dc7bd8dc8f9f3d82661881c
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

- 既有 TeamGroup、Coordinator 字段、会话轮换与 Team MCP 工具协议保持兼容；
- 新增 `makeCoordinator` 与 Team Agent 创建接口为增量协议字段；
- 新约束“一个 Agent 最多属于一个 TeamGroup”在新增成员时强制；存量多 Team 成员记录不会自动拆分，
  需 Owner 手工移出旧 Team 后重新分配；
- 显式 coordinator grant 替换默认 grant 后，未授权的 Team 工具调用继续 fail-closed；
- 无 `agentRole='secretary'` 且无 capabilityProfile 的旧注册不再被隐式视为 coordinator-capable。

## 已知限制

- `TeamMutationLock` 为单 control-plane 进程内锁；多 control-plane 实例共享 SQLite 时仍需数据库级
  advisory lock / 单调 epoch 二次校验；
- Sandbox 删除由 PWA 触发 Team 成员清理；从其他路径直接删除 sandbox 时，失效成员仍由后端 fail-closed 处理；
- Agent 被临时禁用时保留 Team 成员身份与 Coordinator 配置，但不可路由；恢复启用后可继续使用；
- 真实外部 Provider、真实飞书/钉钉链路与多 Agent 任务闭环仍需在部署环境继续验证；
- Qoder worker 镜像本机未构建；Docker E2E 矩阵沿用上一版本结果，本轮未重跑。

## 发布状态

- GitHub fixed Release `dev` assets 已上传并覆盖最新 manifests、core/companion bundle、
  launcher、`runtime-image-manifest.json`、`DEV-RELEASE-0.8.33-dev.1.md` 与 `DEV-RELEASE.md`；
- Pages dev 通道部署成功（workflow run `50039747527`，publish commit `94668cc`）；
- CI workflow run `50039747559`（success，Node 22 / Node 24）；
- Platform Smoke workflow run `50039747482`：`windows-latest` success；`macos-latest` 仍在
  GitHub-hosted runner 排队（基础设施调度问题，非本版代码失败）；
- 已在线下载 Pages dev 与 GitHub Release 的 core/companion/launcher/manifests/
  runtime-image-manifest 并复核 SHA-256、bytes 与提交的 manifests 一致：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
  - `https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json`
  - `https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json`
- 远端 `main`、`feat/connector-access-simplification` 与 `dev` tag 指向最终发布验证 commit。
