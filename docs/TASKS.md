# SHE 任务执行单

> 状态标记：`[ ]` 待做，`[~]` 进行中，`[x]` 完成，`[!]` 阻塞
> 执行原则：按依赖顺序逐项完成；每项至少包含实现、测试、文档三部分。

## M0 仓库与协议基线

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| T0.1 | 初始化 pnpm workspace、tsconfig、vitest、基础包目录 | — | [x] | `pnpm typecheck` / `pnpm test` 可运行 |
| T0.2 | `@she/protocol` 公共类型：版本、capability、actor、conversation、错误码 | T0.1 | [x] | 类型导出完整；capability/错误测试通过 |
| T0.3 | gateway protocol v1：入站事件、命令、交互、RenderIntent、任务事件 | T0.2 | [x] | gateway 类型与契约测试通过 |
| T0.4 | agent protocol v1：session、prompt、cancel、event、health | T0.2 | [x] | adapter 契约类型完整 |
| T0.5 | sandbox protocol v1：spec、role、network、状态、stats、message | T0.2 | [x] | provider 契约类型完整 |
| T0.6 | `@she/core` 领域实体与 Topic/Task 状态机 | T0.2 | [x] | 状态迁移正例/负例测试通过 |
| T0.7 | gateway-sdk / agent-sdk / sandbox-sdk 公开接口骨架 | T0.3–T0.5 | [x] | fluent typecheck；接口文档 |
| T0.8 | 更新架构/兼容文档并记录决策 | T0.1–T0.7 | [x] | 文档与代码一致 |

## M1 控制面核心

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| T1.1 | core ports：Clock/IdGenerator/Topic/Task/Artifact/Event store 接口 | T0.6 | [x] | 纯类型 + fake 实现测试 |
| T1.2 | 事件模型：task/app event、sequence、cursor、幂等键 | T0.3/T1.1 | [x] | 事件回放与 cursor 测试 |
| T1.3 | InMemory repository + `@she/control` TaskService | T1.1/T1.2 | [x] | submit/list/status/cancel 用例测试 |
| T1.4 | 串行 Topic 队列、租约、超时与恢复 | T1.3 | [x] | 并发/重入/租约测试 |
| T1.5 | `@she/store-sqlite` repository 实现与 schema migration | T1.1 | [x] | 重启恢复测试；无外部服务 |
| T1.6 | fake agent adapter 端到端闭环 | T1.3–T1.5 | [x] | 无网络任务闭环测试 |

## M2 OpenCode agent adapter

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| T2.1 | OpenCode HTTP client：Basic auth、`/api/info`、prompt/status/cancel | T0.4 | [x] | fake HTTP 测试 |
| T2.2 | session create/resume、model/variant/permission 映射 | T2.1 | [x] | 会话复用与错误负例 |
| T2.3 | 报告/产物路径校验、超时、中断回收 | T1.6/T2.2 | [x] | 报告缺失/超限负例 |
| T2.4 | OpenCode adapter 与 control 组合测试 | T2.3 | [x] | 完整任务状态闭环 |

## M3 sandbox/broker

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| T3.1 | `@she/sandbox-sdk` provider 接口与 `@she/client` broker client 契约 | T0.5 | [x] | 契约测试 |
| T3.2 | `@she/broker` 独立 daemon：Unix socket、health、registry | T3.1 | [x] | 0600/socket/health 测试 |
| T3.3 | fixed sandbox spec、Docker provider、start/stop/restart/destroy | T3.2 | [x] | fake Docker runtime 测试 |
| T3.4 | inbox/outbox、artifactRef、路径/symlink 防护 | T3.3 | [x] | 越权/逃逸负例 |
| T3.5 | audit/registry 持久化与重启恢复 | T3.2–T3.4 | [x] | 重启恢复测试 |
| T3.6 | Linux/rootless 平台 provider 能力探测与支持矩阵 | T3.3 | [ ] | 宿主能力/路径/UID 负例测试 |
| T3.7 | macOS/Windows 平台适配设计（Docker Desktop/WSL2/named pipe） | T3.6 | [ ] | 设计文档 + 未验证项清单 |

## M4 feishu4dsh 薄接入

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| T4.0 | feishu4dsh 评审回执与 canonical capability 对齐 | T0.8 | [x] | 13 个 v1 channel capability 锁定；评审回复文档 |
| T4.1 | `@she/client` handshake/health/command/interaction/events 实现 | T1.6 | [x] | fake Unix-socket server 契约测试通过 |
| T4.1a | `@she/protocol` / `@she/client` 打包发布、版本矩阵与 golden fixtures | T4.1 | [x] |
| T4.1c | GitHub Release tarball 发布（protocol/client/gateway-sdk）与消费说明 | T4.1a | [x] | Release 资产、SHA、pnpm overrides 示例 | 生成可安装 tarball；两仓库可引用同一 fixture 版本 |
| T4.1b | control-plane `/v1/*` server、事件重放窗口与 snapshot 入口 | T1.6/T4.1 | [x] | fake client 契约测试；cursor_expired 负例 |
| T4.2 | feishu4dsh 依赖 `@she/client` 的接入模块设计落地（SHE 侧参考 bridge + guide） | T4.1 | [x] | 无 SHE 内部 import |
| T4.3 | `/she` 命令透传与只读 RenderIntent 映射（契约/参考桥测试） | T4.2 | [x] | bridge/adapter 测试 |
| T4.4 | 写操作、交互回调、文件审批闭环（SHE 契约侧） | T4.3 | [x] | 联合验收用例 |
| T4.5 | 旧 secretary 兼容/迁移/回滚说明 | T4.4 | [x] |
| T4.6 | feishu4dsh 仓库实际接入与飞书真机验收 | T4.2–T4.5 | [ ] | 目标仓库 patch + 真机闭环 | 迁移文档 |

## M5 多 agent 与凭据

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| T5.1 | dsh agent adapter（后置） | T2.4 | [x] | command runtime adapter、managed model-proxy profile patch、真实 headless smoke |
| T5.2 | 角色/调用关系/深度/fanout/预算策略 | T1.4 | [ ] | 策略负例测试 |
| T5.3 | model proxy / secret boundary | T4.4 | [ ] | 凭据不落盘测试 |
| T5.4 | 升级/回滚/审计与发布矩阵 | T4.5 | [ ] | 运维验收 |

## M6 PWA 本地控制台与安装/更新体验

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| T6.1 | PWA 产品/信息架构与本地 API 契约 | M1 | [x] | 页面、数据源、权限边界文档 |
| T6.2 | 本地 HTTP/SSE 服务与 PWA 静态骨架（manifest/service worker） | T6.1 | [x] |
| T6.2a | GitHub Pages PWA 部署与静态/companion 双模式连接 | T6.2 | [x] | Pages URL 可安装；可连接 127.0.0.1 companion | localhost 可打开/可安装；health 可达 |
| T6.3 | Dashboard/agents/sandboxes/tasks 只读页面 | T6.2/M3 | [~] |
| T6.3a | Sandboxes 只读页面与 broker `/broker/v1/*` 代理 | T6.3 | [x] | list/status/stats；broker 离线提示 |
| T6.3b | Agent/OpenCode health 与 workspace 授权只读列表 | T6.3 | [x] | 只读 health/授权来源 | 信息来自 control plane，无重复状态源 |
| T6.4 | 软件包目录、下载、校验、显式确认安装/更新 | T6.3/T3.6 | [~] |
| T6.4e | Packages 页面：companion/core/runtime 清单与操作入口 | T6.4c3/T7.6 | [x] | `/api/packages` + PWA 卡片；不伪造安装状态 |
| T6.4a | Companion Install & Doctor：白名单 job runner、环境检查、依赖/构建/测试、实时日志 | T6.2a | [x] |
| T6.4b | 安装前 preflight 硬门禁与环境结果 API | T6.4a | [x] | Node/pnpm fail 阻断 install；PWA 实时显示 |
| T6.4c1 | 用户级 Node/pnpm bootstrap（不请求 root） | T6.4b | [x] | `bootstrap-user.sh`/`.ps1`；companion `bootstrap` job |
| T6.4c2 | signed companion installer 与平台安装向导 | T6.4c1/T7.4 | [x] |
| T6.4c3 | PWA 一键 launcher（start.bat / start.command / start.sh） | T6.4c2 | [x] | 下载后自动校验/安装/启动/打开浏览器；不请求 root | checksum/签名、无 root、可回滚 |
| T6.4d | 特权环境（Docker/rootless/系统依赖）instructions-only 支持矩阵 | T6.4b | [x] | 只展示方法；不执行 sudo/不请求 root | 显式同意、checksum、审计、回滚 | PWA 点击触发并实时显示 stdout/stderr | 校验、权限确认、日志、回滚入口 |
| T6.5 | Workspace 授权与只读/读写权限配置页 | T6.3 | [~] | 只允许叶子目录；不可绕过 broker | 授权注册表/PWA 页面完成；Agent Migration 绑定完成；worker 直接模式待统一 |
| T6.6 | Agent 对话/任务布置/报告与产物页面 | T6.3/M2 | [~] | 首版 report artifact 完成；任意工具输出/二进制产物待补 |
| T6.6a | Agent worker + PWA Chat：提交、事件流、实时 text/tool 状态 | T6.6/M2 | [x] | worker+OpenCode+agent.delta 实测 |
| T6.6b | PWA Settings：worker/OpenCode/workspace 配置与重启应用 | T6.6a | [x] | 0600 config；密码仅路径；core restart 后生效 | 与 CLI/gateway 共用同一控制面会话 |
| T6.7 | Gateway 配置与 feishu4dsh 连接状态页 | T6.3/M4 | [~] | 不暴露/不读取飞书 secret 给 agent | 配置/health/secret boundary 页面完成；真机联调待 T4.6 |
| T6.8 | 跨平台安装/更新向导与支持矩阵页面 | T6.4/T3.7 | [~] | Linux 已验证；macOS/Windows 明确状态 | 平台探测与矩阵页面完成；安装向导/真机验收未完成 |
| T6.9 | 本机 AI agent 发现、容器化迁移计划、凭据目录只读挂载与迁移记录 | T6.3/T3.3/T3.5 | [x] | 发现不读凭据内容；根目录 workspace 阻断；broker host mount 负例测试；PWA 勾选/配置/执行 |
| T6.10 | 用户级 companion 登录自启动与安装版开发者工具隐藏 | T6.4/T7.8 | [x] | 不写系统服务、不请求 root；安装版不执行源码依赖安装 |
| T6.11 | Packages Sandbox 镜像下拉、默认资源和卡片等高滚动 | T6.4e | [x] | 镜像预设/自定义、默认网络/资源、本机镜像检测；Agent Migration 使用默认值 |
| T6.12 | Headless persistence 环境检查：systemd --user、linger、companion autostart、OpenCode/Feishu health | T6.10/T6.3b | [x] | 无登录运行建议、修复命令、persistenceReady 摘要 |
| T6.13 | Sandboxes 创建表单与 Agent Migration 镜像/网络/资源说明 | T6.3/T6.9 | [x] | PWA 调用 broker create；说明镜像/命令/网络/挂载/资源 |
| T6.14 | Sandbox 启动命令解析、CPU/内存/PID/网络语义与 worker/agent 边界说明 | T6.13 | [x] | 引号命令不被错误拆分；worker 明确不在 sandbox；Chat 快速验证入口 |
| T6.15 | feishu4dsh 安装前置检查与 PWA 受控 dsh 插件安装 | T6.7/T4.6 | [~] | 不读 secret；无 sudo；不自动装服务；真机联调待 T4.6 |
| T6.16 | Agent Runtime Recipe：预构建 agent 镜像、digest 锁定与 sandbox 路由 | T6.13/T5.2 | [~] | 不在只读 rootfs 自动安装；secret 不进镜像；失败回滚 |
| T6.17 | Topic 与 Chat 会话模型整合：多 AgentSession 列表、颜色区分、session transcript 与切换隔离 | T6.3/T6.6 | [x] | 不同 session 独立消息；同 session 串行、不同 session per-session 并行；Topic 可直接进入 session |
| T6.18 | Agent interactive question / form 实时转发与回复 | T6.17/T8.11 | [x] | OpenCode question form → Gateway interaction.requested → PWA reply → 同一 turn 继续 |
| T6.19 | Tasks 与 Events 合并为 History | T6.3 | [x] | Tasks/Events 双 tab；深链兼容 |
| T6.20 | Topic/Session Chat 历史清空与最新消息滚动 | T6.17 | [x] | 清空仅隐藏 transcript；Task/Event/Artifact 保留；默认滚到最新、上拉阅读历史 |
| T6.4f | Packages 依赖目录与缺失依赖安装指引 | T6.4e | [x] | requirement/用途/状态/安装命令/官方文档；不自动执行系统安装 |

## M7 Companion / Core 分层与自更新

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| T7.1 | 定稿 companion/core ADR 与 `companion-api.v1` 契约 | M6 | [x] | ADR-0001 + API 契约文档 |
| T7.2 | 从 `apps/pwa/server.mjs` 抽出 `apps/companion` | T7.1 | [x] | companion 不 import core 内部 |
| T7.3 | 定义 `run-core` 入口与 release manifest schema | T7.1 | [x] | core 可由 companion 以稳定入口启动 |
| T7.4 | core bundle 打包、版本目录、current/previous | T7.3 | [x] | `she-core-<version>` 可安装/切换 |
| T7.5 | staging/pending/停止/切换/健康检查/回滚 | T7.4 | [x] | 更新失败自动回滚 |
| T7.6 | PWA 更新 UI 与实时阶段日志 | T7.5 | [x] | 下载/安装/重启/回滚进度可见 |
| T7.7 | companion 自身升级边界 | T7.2 | [x] | PWA 不替换运行中的 companion |
| T7.8 | supervisor 管理的 companion 页面内重启/停止/更新 | T7.7 | [x] | 版本可见；checksum；失败回滚；非 supervisor 模式禁用 |

## M8 全局运维与平台化

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| T8.1 | Global readiness dashboard：companion/control/broker/proxy/credential/capability/sandbox/agent/task 聚合 | M6/T5.3 | [x] | 纯函数 readiness 测试 + PWA 深链 |
| T8.2 | Sandbox repair 诊断/修复 API | T3.5/T5.3 | [x] | container/image/network/sidecar/token 诊断；安全 repair；测试 |
| T8.3 | 预构建 Agent 镜像规范与 recipe 关联 | T6.16 | [x] | image ID/registry digest pin；recipe/version 标签校验；无 secret；runtime smoke |
| T8.4 | dsh provider/profile patch overlay | T5.1/T8.3 | [x] | YAML 局部 merge 不覆盖用户 provider/注释；真实 dsh headless model-proxy smoke |
| T8.5 | OS keychain credential backend | T5.3 | [ ] | Linux Secret Service/macOS Keychain/Windows Credential Manager |
| T8.6 | Unified Operational Health API | T8.1 | [x] | checks + remediation + target route |
| T8.7 | Windows/macOS Docker Desktop 验收 | T3.7 | [ ] | lifecycle/proxy/workspace 真机矩阵 |
| T8.8 | PWA browser E2E 与可访问性基线 | T6.3 | [ ] | 关键路径自动化 |
| T8.9 | 已停止 egress sandbox → model-proxy 安全转换（保留 home/cache/workspace，失败回滚） | T8.2/T6.16 | [x] | 转换 API/PWA/audit；expectedBinary 预检；real-Docker smoke |
| T8.10 | stopped sandbox 用当前镜像重建 main container，保留持久数据/capability/credential | T8.2/T8.9 | [x] | recreate API/PWA/audit；rename rollback；real-Docker smoke |
| T8.11 | internal-network HTTP Agent host UDS tunnel + sidecar 0.2.0 | T8.2/T8.10 | [x] | OpenCode health/diagnostics/adapter via UDS；real-Docker tunnel smoke |
| T8.12 | Agent disabledByUser 与 health-derived not-routable 语义分离 | T8.6 | [x] | protocol/manager/PWA/diagnostics tests |
| T8.13 | Unix socket 长路径安全预算与确定性短路径 fallback | T8.11 | [x] | Agent tunnel + control/broker/model-proxy runtime socket；长 dataRoot real-Docker E2E |
| T8.14 | model-proxy path prefix 边界匹配加固 | T5.3 | [x] | `/v1evil` 不匹配 `/v1`；HTTP 负例测试 |
| T8.15 | model-proxy capability TTL 与自动续期 | T5.3/T8.13 | [x] | 默认 30 天；start/health/repair/chat resolve 自动 reissue；token 原子替换；过期告警视图 |
| T8.16 | model-proxy capability 配额运行中调整（maxRequests / maxRequestBytes / maxTotalTokens / maxEstimatedCostUsd；0 = 不限） | T8.15 | [ ] | 不重建 sandbox / 不换 capability token；control-plane 与 broker 同步更新；PWA 可编辑；usage 保留；审计与重启持久化；3/3→0 后下一请求立即恢复；见 `docs/20261221-需求-model-proxy配额运行中调整.md` |
| T7.9 | Core bundle ESM/CJS runtime smoke gate | T7.4 | [x] | build:core 启动 control-plane+broker 并做 socket health；捕获 dynamic require 回归 |

- 2026-12-14：实施 Connector 访问模型简化：Owner Connector（owner-only + Coordinator Agent）与 User Connector（allowlist/open + Direct Worker Agent）；普通 UI 移除 UserAgentGrant 创建入口，保留 legacy-grant 兼容；user 会话 key 加入 principal 隔离；新增任务单 `docs/20261214-任务-Connector访问模型简化与术语统一.md`。

- 2026-12-15：实施 Team 工具三级策略（none/worker/coordinator）与 Worker→Coordinator 协作；User Connector 允许 worker 工具策略；新增 `team_escalate_to_coordinator` / `user.escalation`；任务单：`docs/20261215-任务-Team工具分级与Worker-Coordinator协作.md`。

## M9 真正 Flat Team 与动态 Agent 管理

> 规划：`docs/20261209-规划-真正FlatTeam与动态Agent管理.md`
> 原则：每个 Slice 先实现最小闭环，再补 UI/E2E；旧 `agentRole` 兼容读取，不一次性删除。
> 2026-12-16 更新：Team Coordinator 身份权威统一为 `AgentGroup.coordinatorAgentId`；Task 级 `coordinatorAgentId` 仅作审计，不再授权。见 `docs/20261216-任务-AgentRole收敛与Team协调权限统一.md`。

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| FT0.1 | 评审并冻结 Flat Team 目标模型、术语和兼容策略 | — | [x] | 规划文档状态改为已确认 |
| FT0.2 | 盘点 `agentRole`、Connector binding、TeamTool、WorkerGroupRouter 使用点 | — | [x] | 规划中的现状审计与影响清单 |
| FT0.3 | 定义 ConversationRoute / TeamLeadGrant / Agent work queue 协议类型 | FT0.1 | [x] | ConversationRoute、TeamLeadGrant、Agent work/metrics、ModelControl 协议均已落地 |
| FT0.4 | 确定 external actor → Group owner/permission 映射 | FT0.1 | [x] | Connector `ownerActorId` + Group enabled/member 校验；越权负例 |
| FT0.5 | 定义 Group owner、Connector→Group、Topic→Group 归属约束 | FT0.1 | [x] | Connector groupId/defaultAgentId、Group enabled/member、1 Connector/Group 校验 |
| FT1.1 | SQLite migration：ConversationRoute + 索引 + 兼容读取 | FT0.3 | [x] | 迁移/重启/缺 Topic 负例测试 |
| FT1.2 | ConversationRoute service：get/put/switch/resolve/audit | FT1.1 | [x] | 正常、禁用 Agent、未知 Agent、跨 Topic/session 负例 |
| FT1.3 | Gateway message/command 使用 active route，不再固定 connector.agentId | FT1.2 | [x] | 普通消息、`/agent`、`/submit` 均使用并回写 active route |
| FT1.4 | PWA Chat 切换当前会话 Agent 并新建/复用 session | FT1.3 | [x] | Agent/Session 选择器；Gateway ConversationRoute API/CLI 已可用 |
| FT1.5 | Gateway `/agent`、`/agent new` 命令和权限校验 | FT1.4 | [x] | 命令、session 切换、ownerActorId 越权与 Agent 不可用负例 |
| FT1.6 | Connector 归属 Group，固定 Agent 改为默认/初始 Agent | FT1.3 | [x] | 新增 groupId/defaultAgentId/ownerActorId；旧 agentId alias；PWA Group/默认 Agent 表单 |
| FT2.1 | SQLite migration：TeamLeadGrant、Group owner/connector、Task 树审计字段 | FT0.3 | [x] | v21 migration；Task root/coordinator；TeamLeadGrant 持久化测试 |
| FT2.2 | TeamLeadGrant service：grant/revoke/validate/expiry | FT2.1 | [x] | scope、成员资格、过期、撤销负例 |
| FT2.3 | TaskSubmissionService：写入 rootTaskId/coordinatorAgentId，任意 Agent 可成为 root coordinator | FT2.2 | [x] | TaskService 自动 root/inherit；根/子任务测试 |
| FT2.4 | TeamToolService：按 lead grant + 任务树授权，不再按全局 secretary 角色 | FT2.3 | [x] | Task coordinator 动态委派、MCP 权限、worker 越权负例 |
| FT2.5 | WorkerGroupRouter：去掉 agentRole worker 限制，按成员/capability/health/配额选人 | FT2.2 | [x] | 任意组内 enabled Agent 可被选中 |
| FT2.6 | AgentGroupService：Group owner 权限、TeamGroup 成员通用化 | FT2.5 | [x] | 移除全局角色限制；local-owner/token 边界；legacy 兼容与负例 |
| FT2.7 | Federation 权限从全局 Secretary 改为 lead grant | FT2.6 | [x] | activeTeamLead 解析双方；worker 与无 lead 拒绝 |
| FT2.8 | PWA Teams：任务树 coordinator、lead、工作负载；移除固定角色标签 | FT2.4 | [x] | Coordinator/Member 标签与设置/撤销 UI；任务列表已有 agent/depth |
| FT2.9 | MCP `team_context` 返回动态 role/grant 语义 | FT2.4 | [x] | task coordinator/team lead 动态 role；旧 wire role 兼容 |
| FT3.1 | AgentWorkScheduler：per-agent FIFO、CPU 默认并发、可调上限、slot 获取/释放 | FT0.3 | [x] | 达上限 reservation=false；不同 Agent 并行 |
| FT3.2 | TaskRunner 接入 scheduler，未获 slot 保持 queued；同 session 强制串行 | FT3.1 | [x] | TopicQueue claim 前 reservation；TaskRunner finally release；测试通过 |
| FT3.3 | 持久化/恢复 queue 状态和 stale running 处理 | FT3.2 | [x] | SQLite active count 跨进程并发；queued/running 持久化；lease recovery |
| FT3.4 | `GET /v1/agents/:id/work`、`GET /v1/agents/:id/tasks` | FT3.2 | [x] | client/server 契约测试 |
| FT3.5 | `agent.work.*` 事件与 PWA per-Agent workload | FT3.4 | [x] | started/finished 事件；Agents 页并发与 queued 视图 |
| FT3.6 | 与 Topic lane、CommunicationDeliveryWorker、cancel/retry 联调 | FT3.5 | [~] | AgentTurnCoordinator 限流已接入 task+inbox；跨进程/取消专项待补 |
| FT4.1 | `GET /v1/agents/:id/models` 统一 model catalog | FT0.3 | [x] | AgentModelCatalogView；client/server 测试 |
| FT4.2 | `PATCH /v1/agents/:id/model` 权限与校验统一 | FT4.1 | [x] | catalog 校验、null 清除、非法模型负例 |
| FT4.3 | `PATCH /v1/sessions/:id/model` 统一 session override | FT4.1 | [x] | ModelControlService 统一校验/元数据/runtime live switch |
| FT4.4 | CLI：`agent models`、`session model` 命令 | FT4.2/FT4.3 | [x] | 命令与 JSON 输出复用统一的 Agent/Session API |
| FT4.5 | Gateway：`/model agent ...`、`/agent` 权限与审计 | FT4.2/FT1.5 | [x] | Group owner/ownerActorId/成员校验；模型列表与设置 |
| FT4.6 | PWA Agents/Chat/Teams 统一模型控件与 Group 批量设置 | FT4.1 | [x] | Agents/Chat 统一 API；Teams 逐 Agent与批量应用、部分失败提示 |
| FT5.1 | 旧 agentRole/Connector/TeamGroup/owner 数据迁移与 dry-run | Slice 1–2 | [x] | startup 自动迁移 legacy Team Secretary；旧 Task fallback；兼容测试 |
| FT5.2 | 更新 GATEWAY、Flat Team、Team MCP、CHAT/TOPIC、CLI 文档 | Slice 1–4 | [x] | 新增 routing/coordinator/work-queue/model/compatibility 文档；旧设计加 superseded 注记 |
| FT5.3 | 动态会话路由 E2E | Slice 1 | [~] | service/server tests 通过；真实飞书/钉钉真机待验 |
| FT5.4 | 动态 lead delegation E2E | Slice 2 | [~] | task coordinator/TeamLeadGrant/worker delegation service tests；真实 runtime 待验 |
| FT5.5 | per-Agent queue/concurrency E2E | Slice 3 | [~] | queue/coordinator/server tests；跨进程/真实 Docker 待验 |
| FT5.6 | 模型控制 E2E（PWA/CLI/Gateway） | Slice 4 | [~] | service/server/Gateway/PWA type tests；真实 provider 待验 |
| FT5.7 | release notes 与兼容矩阵 | 全部 | [x] | `docs/FLAT-TEAM-COMPATIBILITY.md` 与迁移/回滚边界 |

## M10 人机小团队后续阶段

> 规划：`docs/20261216-规划-人机小团队后续阶段与发布边界.md`
> 前提：第一阶段 AgentRole/Team Coordinator 收敛已完成（`0.8.28-dev.1` / core `0.4.25-dev.1`）。

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| MX1.1 | TaskRunner 强制注入 `taskId/topicId/agentSessionId` 元数据（审核 4.1 P0） | — | [x] | Team MCP actor context 三字段完整；子任务树字段正确 |
| MX1.2 | TaskWorker→Runtime→Team MCP→Task report 集成测试 | MX1.1 | [x] | 子任务 parent/root/coordinator/session 与报告投递断言通过 |
| MX2.1 | Coordinator-first 审批路由与 Owner 强制升级 | MX1.1 | [ ] | grant 范围外/critical/task_execution 强制进 Owner 队列 |
| MX2.2 | Owner Digest、分页/筛选、审批卡片与命令兜底 | MX2.1 | [ ] | 摘要→同意查看→勾选批准/拒绝；TTL 到期 fail-closed |
| MX3.1 | 统一 Agent 状态模型与全局 Fleet 视图 | — | [ ] | Task turn / mailbox turn / queue / lease 统一可见 |
| MX3.2 | 统一取消、pause、sandbox stop 结算与 lease 自动恢复 | MX3.1 | [ ] | 取消幂等、终态不可覆盖、stop 后任务转 interrupted/needs_attention |
| MX3.3 | Task 与 Mailbox turn 的 per-AgentSession 串行化、busy 状态对齐与 conflict 重试（待开发） | MX3.1 | [ ] | 同一 AgentSession 任意时刻最多一个 active prompt；Worker→Coordinator 与用户消息并发时不裸报 `session already has an active prompt`；mailbox/任务不丢；等待规避与边界见 `docs/20261221-待开发-同Session并发Prompt冲突.md` |
| MX4.1 | Capability profile 与 sidecar `/v1/capabilities` 握手取交集（审核 4.3） | — | [ ] | 握手失败 degraded 且禁止 Coordinator 路由/Grant |
| MX4.2 | TaskWorker 与宿主 OpenCode 凭据解耦（审核 4.5） | — | [ ] | 纯沙箱部署无宿主机 OpenCode 也可执行任务 |
| MX4.3 | User escalation 频道回写或显式非目标（审核 4.6） | MX1.1 | [ ] | 持久任务/回写或明确 waiting/expired 展示 |
| MX4.4 | 安全加固：mount denylist、Companion nonce、审批 payload 脱敏 | — | [ ] | 负例测试与安全审查通过 |
| MX4.5 | notices/CI 可复现性与 nightly real-Docker E2E | — | [ ] | ci/nightly 绿灯；dev→stable 晋级清单明确 |

## M11 Team 协作可靠性与多 Key 模型（待开发）

> 需求文档：
> - `docs/20261222-任务需求-Team协作审批、队列与通信治理.md`
> - `docs/20261222-任务需求-Sandbox多APIKey支持（含Codex与ClaudeCode）.md`

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| M11.1 | `she_team` MCP permission 自动放行与 MCP 身份透传 | — | [x] | 允许范围内 `she_team` 工具不产生人工审批；外部 MCP 仍 ask/deny；越权工具直接拒绝 |
| M11.2 | 工具权限 action 归一化与 risk 修正（Bash 不应误判 high） | — | [x] | 普通 Bash 归一化为 shell/medium；high/critical 保留 fail-closed；fixture 覆盖 Codex/Claude/ACP |
| M11.3 | Team 内部审批代批策略 + Coordinator 控制路径唤醒 | M11.1/M11.2 | [x] | 有内部授权时 Worker→Coordinator 工具审批不再找 Owner；无授权/超范围直接 Owner 且带原因 |
| M11.4 | Grant 提示与引导（PWA/Connector/Approvals） | M11.3 | [x] | 缺 ApprovalGrant/超 maxRisk 时给出明确原因、跳转/一键创建入口；Connector 文字兜底 |
| M11.5 | 审批过期/取消回送 runtime + 释放 active prompt | M11.3 | [x] | expired/cancelled 均回送 reject/cancel；Worker 不再悬挂 active prompt |
| M11.6 | per-AgentSession 串行锁、waiting/queue 状态与 conflict 重试 | M11.5 | [x] | Task/mailbox 同 Session 不并发 prompt；waiting 释放 Agent 槽并保留 Session；控制事件走独立回调/消息类；每 Agent 5 个排队任务背压 |
| M11.7 | Worker 激活与 deferred 语义收口 | — | [x] | 明确 `team_delegate_task`；无 Team Session 的 `team_send_message` 返回明确原因/跳过；成员状态拆分 online/hasActiveSession/hasTeamTopicSession/busy |
| M11.8 | 通信治理：批处理、report 去重、wake/reply 语义、线程回路保护与 token 观测 | M11.6 | [x] | 5 条普通消息可合并 1 次 prompt；单任务仅 1 次权威 report；超线程预算停止/升级并审计 |
| M11.9 | Sandbox 多 API Key 聚合 Route，覆盖 Codex / Claude Code | — | [ ] | 同一 Codex/Claude Sandbox 多 Key 切模型不重建；无真实 key 入 sandbox；审计按 route 可区分 |

## M12 Topic 降级为归类标签（双线协同：Topic 线）

> 设计：`docs/20261223-设计-共享目录与Topic降级协同迁移.md`
> Phase 0 冻结与兼容契约：`docs/20261223-Phase0-Topic降级语义冻结与兼容契约.md`
> 顺序：先解锁 SharedFolder/Team 协作，再做 Workspace 存储迁移。

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| TP0.1 | Phase 0 语义冻结：Workspace 最小字段、Topic 单可选主标签、旧输入兼容、未归类占位策略 | — | [x] | `docs/20261223-Phase0-Topic降级语义冻结与兼容契约.md`；旧输入合同测试通过 |
| TP0.2 | Topic 迁移 dry-run 与诊断计数（`GET /v1/admin/topic-migration-dry-run`、client、CLI） | TP0.1 | [x] | 只读报告含派生 Workspace、受影响记录、`legacy_topic_reads`/`missing_workspace_id`/`legacy_queue_claims`；service/server 测试通过 |
| TP0.3 | 旧输入兼容回归：`topicId`-only、`conversationKey`-only | TP0.1 | [x] | TaskSubmission/API 合同测试持续通过 |
| TP1.1 | A2A/Team Session/审批去 Topic 化（不改 schema） | TP0.1 | [x] | 委派/成员状态/Coordination/审批唤醒/Federation 不再要求 Topic 一致；legacy Topic 仅 fallback |
| TP1.2 | Coordinator→Worker→审批→Coordinator→Worker 真实闭环 E2E | TP1.1 | [x] | `topic-team-runtime-e2e.spec.ts`：真实 RuntimeSidecar/HttpAdapter + TaskWorker + CommunicationDeliveryWorker + ApprovalService 闭环通过 |
| TP2.1 | Workspace 实体、additive `workspaceId`、双写/回读与回填 | TP0.2/TP1.1 | [x] | SQLite v31 + WorkspaceService + `/v1/workspaces` + 7 类记录双写/回填/shadow；旧 `topicId`/`conversationKey` 输入继续工作；`main.ts` 启动接线完成 |
| TP2.2 | ConversationRoute 收口 + `/session new` 无 Topic + preferred Session 新键 | TP2.1 | [x] | `ConversationRoute` 成为 owner/user（principal-scoped key）权威；无 Topic 经隐藏 `__unfiled__` 占位创建/切换/恢复 Session；`AgentSessionPreference` 按 `(agentId, workspaceId)` 双写，旧 Topic preference fallback 通过 |
| TP3.1 | TaskQueue v2（Session/Agent/Workspace）与 TopicQueue legacy adapter | TP2.1 | [x] | 全局 claim 不依赖 Topic active/存在；同 Session 硬串行（含 waiting）、per-Agent 并发、Workspace 写锁（read-only 与 waiting 不占锁）；`SHE_QUEUE_MODE=legacy` 可回退；`SHE_QUEUE_WORKSPACE_LOCK=0` 可关锁；SQLite 事务回滚与重启恢复测试通过 |
| TP3.2 | Schedule/Proposal/WorkTask/TaskExecutionGrant 范围迁移 | TP2.1 | [x] | 绑定 Workspace/Team/TaskTree；Topic 仅筛选标签；查询/事件/派发不再要求 active Topic |
| TP3.3 | Transcript/事件权限/UI/CLI/Gateway 去 Topic 强依赖 | TP2.2/TP3.1 | [x] | Transcript 按 Session 查询、事件按 Principal/Session/Task/Team/Workspace 授权、PWA 主筛选与 CLI 交互提交切到 Workspace/Team、直接提交去 active-Topic 门禁、Chat Workspace 主入口与 Gateway `/tag` 软标签命令完成；首个空白 `/submit` 的 legacy 自动建 Topic 保留到 TP4.1 关闭 |
| TP4.1 | SQLite Contract：`topic_id` 可空、旧字段清理、legacy adapter 移除 | TP3.x | [x] | Stage 1：SQLite v36 可空 `topic_id` 与硬范围触发器；Stage 2：领域/协议/API 可选 `topicId`、SQLite v37 放宽 `leases.topic_id`、停止占位写入；Stage 3：SQLite v38 删除 Topic 旧执行字段、服务/PWA/CLI 解耦；Stage 4：SQLite v39 删除 `topics.conversation_key` 与索引，`Topic.conversationKey` / `TopicRepository` 旧查找、`conversationKey`-only 自动建 Topic、legacy `TopicQueue` / `SHE_QUEUE_MODE` / `unfiled-topic.ts` 全部移除；审核修复 deferred worker Workspace/Team 硬范围、TaskRunner Team-only Session 复用、旧 Session workspace 回填、配额检查顺序、HTTP `workspaceId` 校验、event-access 去 conversationKey；v35→v39 升级与备份恢复演练通过 |

## M13 Team 共享目录与 share2x（SF 线）

> 规划：`docs/20261223-规划-Team文件交接与低Token协作.md`
> 协同：`docs/20261223-设计-共享目录与Topic降级协同迁移.md`
> 依赖：TP1.1 已解除 Team/A2A 的 Topic 硬依赖；Workspace 项目根层由 TP2.x 继续接入。

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| SF1.1 | Per-agent shared folder 约定与自动准备：稳定资源 ID、owner=Agent、Team Agent 创建前挂载自己 `/shared/<id>` rw | — | [x] | 确定性 `agent-<16hex>-shared`；不新增 schema 字段；`prepareTeamAgentMounts` 与 provisioning 集成测试通过 |
| SF1.2 | Team 成员 ro 绑定编排：加入/移除 Team 自动展开 bindings；忙碌 skip + 审计；`team-sync` 重试（M14 已收敛为 Coordinator 中心星型） | SF1.1 | [x] | 成员变更触发同步；运行中仅空闲 rebind；16 挂载上限 fail-closed；单测覆盖 |
| SF1.3 | 目录树与消息指针：`tasks/<taskId>/{brief.md,inputs/,notes/,result.md,result/}`；prompt/工具描述只传路径 | SF1.1 | [x] | Team prompt、Worker/Coordinator 工具描述、Qoder adapter 与 `/outbox` 边界一致 |
| SF1.4 | 删除 `team_send_file`：从协议工具清单、工具定义、工具面、prompt、测试中移除 | SF1.3 | [x] | 当时 Coordinator 21 / Worker 9，M14 进一步精简为 16 / 6；`tools/list` 无 `team_send_file`；无残留模型调用面 |
| SF1.5 | Worker 结果写自己 shared folder，Coordinator 直接 ro 读取；不依赖宿主 outbox 回读 | SF1.2/SF1.3 | [x] | prompt 固化 `result.md` 路径；挂载即直读；未新增文件拷贝路径 |
| SF1.6 | 跨 Team 同 broker 共享：显式 ro 绑定 + owner/admin 权限 + 跨主机 fallback 说明 | SF1.2 | [x] | `POST /v1/shared-workspaces/:id/share` owner/admin share2x 入口；PWA 个人目录“共享（只读）”；同 broker 跨 Team ro 直读；跨主机/federation 仅内部 broker transfer/export fallback 文档化 |
| SF2.1 | 测试：per-agent folder、Team ro 绑定、share2x、消息指针、忙碌 skip、权限/rebind/16 上限、`team_send_file` 已移除 | SF1.1–SF1.5 | [x] | `agent-shared-folder-service.spec.ts` 等定向测试通过 |
| BL1.1 | 批量重启/重建服务与 API（restart/recreate、scope、busyPolicy、锁、审计） | — | [x] | `POST /v1/sandboxes/batch-lifecycle`；all/team/agents scope；skip/wait/force(confirmForce)；全局锁 + per-sandbox 锁；逐项隔离失败与审计事件 |
| BL1.2 | 批量重建与 shared mount/model-proxy 刷新 | BL1.1/SF1.2 | [x] | recreate `refreshSharedMounts=true` 经 `AgentSharedFolderService.planAgentMounts` 重算；start/restart 由 broker 核验 model-proxy capability/sidecar/token |
| BL1.3 | PWA Sandboxes 页“重启全部/重建全部” | BL1.1 | [x] | 工具栏入口、范围/忙碌策略/刷新挂载确认、逐项结果列表 |
| BL2.1 | 批量生命周期单测/路由测试 | BL1.1–BL1.3 | [x] | `sandbox-batch-lifecycle-service.spec.ts`、`sandbox-batch-lifecycle-routes.spec.ts`、`agent-shared-folder-service.spec.ts` 通过 |
| SF1.7 | Workspace 任务路径整合：`/shared/<agentSharedId>/projects/<workspaceId>/tasks/<taskId>/`；无 Workspace 回退 `tasks/<taskId>/` | TP3.1/SF1.3 | [x] | `personalTaskRoot`/`personalTaskDir`；Team prompt 与 Flat/Qoder 工具描述携带 Workspace 路径；安全路径段校验 |
| SF1.8 | PWA/Client shared-folder 收尾可视化：Team sync 重试入口、同步结果、personal 标记、待重绑审计投影 | BL1.1/SF1.2 | [x] | `@she/client syncTeamSharedFolders`；PWA Team sync 面板与逐 Agent 结果；`AgentGroupAuditEventView.pending` 投影并在 Teams 审计展示 |
| SF1.9 | Workspace 写意图接线：`team_delegate_task` Worker 子任务默认 `workspaceWriteIntent: 'personal-shared-folder'`，支持受控枚举显式 `workspace-root`，根任务保持默认 | TP3.1/SF1.7 | [x] | 同 Workspace 根任务持锁时 Worker 子任务可 claim，第二个 root 任务保持 queued；默认/显式/非法枚举测试与 `team-tool-service.spec.ts` 集成测试通过 |

## M14 A2A 消息指针、Task 报告前缀与 Team 星型共享空间

> 文档：`docs/20261223-优化-A2A消息与Team共享空间.md`

| ID | 任务 | 依赖 | 状态 | 验收 |
|---|---|---|---|---|
| A2A2.1 | Task 可选 `title` / `resultPath` + SQLite v40 + `[task id · title]` report 头 | M13 | [x] | Task/DB/task.report 全链路保留标题；匿名后台回复不再出现 |
| A2A2.2 | 指针优先委派：`briefPath/inputPaths/resultPath` + 可选 `request` + `/shared/` 校验 | A2A2.1 | [x] | 消息不携带 session 历史/文件正文；Worker 只读共享区指针 |
| A2A2.3 | Worker 完成回传压缩为状态 + `result.md` 路径；`task.report` 使用 fresh runtime session | A2A2.2 | [x] | 不 resume Coordinator 交互 session；不重复粘贴正文 |
| TEAM2.1 | Team 共享空间星型拓扑：本人 rw / Coordinator↔Worker 双向 ro / Worker 不互挂 | M13 | [x] | Worker 恒 2 mounts；Coordinator 超 16 仅该项 fail-closed |
| TEAM2.2 | 一键入口 `ensureTeamSharedSpace` + `POST /v1/shared-workspaces/team-shared-space` + Coordinator 切换重算 | TEAM2.1 | [x] | API/Client/PWA 一键创建与幂等同步通过 |
| TOOL2.1 | Coordinator 工具重叠审核与精简：21→16、Worker 9→6 | M13 | [x] | 移除 reply/get_message/get_task/backup_list 模型面；escalation 不计入 Coordinator；旧名仅内部兼容 |
| TEST2.1 | 定向与全量测试 | A2A2.x/TEAM2.x/TOOL2.1 | [x] | typecheck / Vitest / PWA build 通过 |

## 当前执行记录
- 2026-12-24：发布 dev 通道 companion `0.8.63-dev.1` / core `0.4.60-dev.1`：包含 Task `title/resultPath` 与 SQLite v40、`task.report` `[task id · title]` 前缀与紧凑 result.md pointer、委托完成报告 fresh runtime session 且单轮 dispose、A2A `briefPath/inputPaths/resultPath` 指针化委派与消息、一键 Team 星型共享空间（Worker 恒 2 挂载、Coordinator 超 16 仅自身 fail-closed），以及 Coordinator 工具面 21→16 / Worker 9→6；本地 `pnpm release:check-versions`、`pnpm security:check`（1382 files）、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（234 files / 1359 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core smoke、companion verify 与 release hygiene（1516 files）通过；GitHub Release `dev` 资产与 Pages `/dev` 在线 manifest/bundle/launcher SHA-256 及 bytes 复核一致；发布提交 `0cfd3e6` 的 CI run `51480734786` 与 Pages run `51480734827` success，Platform Smoke run `51480734887`（Windows + macOS）首轮 macos-latest 排队被取消、重跑失败 job 后 success；发布前已完成去敏审计。
- 2026-12-23：实施 A2A 消息与 Team 共享空间优化：Task 新增可选 `title/resultPath`（SQLite v40），`task.report` 统一加 `[task <id> · <title>]` 头并以状态 + `result.md` pointer 取代 Worker 原文；`team_delegate_task` 支持 `briefPath/inputPaths/resultPath` 指针优先与 `/shared/` 安全校验，`request` 降为可选短备注（指针模式限 300 字）；`team_send_message` 同步支持 `taskId/title/paths` 结构化指针；`CommunicationDeliveryWorker` 对 `task.report` 启用 fresh runtime session，不 resume Coordinator 交互上下文；`AgentSharedFolderService` 改星型拓扑（Worker 恒 own rw + Coordinator ro，Coordinator 挂全部 Worker ro）并新增 `ensureTeamSharedSpace` / `POST /v1/shared-workspaces/team-shared-space` 一键入口与 Coordinator 切换自动重算；Coordinator 工具面 21→16、Worker 9→6（移除 `team_reply_message/team_get_message/team_get_task/team_backup_list` 模型面，`team_escalate_to_coordinator` 不计入 Coordinator，旧名保留内部兼容 dispatch）；`task_backup_status` 合并列出/查询。`pnpm typecheck`、`pnpm test`、`pnpm pwa:build` 通过；文档：`docs/20261223-优化-A2A消息与Team共享空间.md`。
- 2026-12-23：发布 dev 通道 companion `0.8.62-dev.1` / core `0.4.59-dev.1`：包含 Team context 共享文件夹真实挂载路径解析与挂载模式提示、PWA 共享区 Agent 多选授权、Team 个人共享区一键同步文案/幂等复用，以及 DSH/OpenCode/Claude Code/Codex/Kimi/Qwen/MCode sandbox-agent 内部权限对齐（DSH `/shared` Landlock 放行、OpenCode `external_directory` 放行、ACP `additionalDirectories`）；本地 `pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（234 files / 1351 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core smoke、companion verify 与 release hygiene（1514 files）通过；GitHub Release `dev` 资产与 Pages `/dev` 在线 manifest/bundle/launcher SHA-256 及 bytes 复核一致；发布提交 `16acf54` 的 CI/Pages 通过；最终验证提交 `63939d9` 的 CI（Node 24 PWA layout smoke 首轮 headless Chrome ECONNREFUSED，重跑失败 job 后通过）、Pages 与 Platform Smoke（Windows + macOS）均 success；发布前已完成去敏审计。
- 2026-12-23：发布 dev 通道 companion `0.8.61-dev.2` / core `0.4.58-dev.2`：包含 Topic 降级 Phase 0–4.1、Workspace/ConversationRoute 硬范围、TaskQueue 收口、SQLite v31–v39 Contract、SharedFolder 协同与审核修复；`0.8.61-dev.1` 首轮发布后 CI PWA layout smoke 暴露 Schedules 超长 Team 名称横向溢出，追加 `c016f76` 修复并以 `dev.2` 重新发布；本地 `pnpm typecheck`、`pnpm test`（233 files / 1342 tests）、`pnpm pwa:build`、notices/security/release versions、`build-dev-release.sh`、core smoke、companion verify 与 release hygiene（1512 files）通过；GitHub Release `dev` 资产与 Pages `/dev` 在线 manifest/bundle/launcher SHA-256 及 bytes 复核一致；CI run `51320662359`、Pages run `51320662398`、Platform Smoke run `51320662466` 均 success；发布前已完成去敏审计。
- 2026-12-23：Topic 降级 Phase 4.1d——Stage 4 Contract 收口与代码审核：Core/协议删除 `Topic.conversationKey`、`TopicCreatedPayload.conversationKey`、`CreateTopicRequest.conversationKey` 与 `TopicRepository.findActiveByConversation/listByConversation`；SQLite v39 删除 `topics.conversation_key` 与 `idx_topics_conversation`；关闭 conversationKey-only 与首个空白 `/submit` 自动建 Topic，`TopicManagementService.createTopic` 不再写 ConversationBinding，PWA/CLI 同步要求 Workspace/Topic 硬范围；删除 `TopicQueue`、`SHE_QUEUE_MODE=legacy`、worker legacy loop、`unfiled-topic.ts` 与 `ensureUnfiledTopicId` 残留；审核修复 deferred communication worker 按 Task Workspace/Team 与 Session metadata 绑定、TaskRunner Team-only 复用同 Team Session、TaskSubmission 复用旧 Session 回填 workspaceId、用户配额在范围解析后按 Workspace 计数、`/list` `/status` `/stop` 与用户任务授权去 Topic conversationKey、Session `conversationKey` 查询改走 ConversationRoute、HTTP 校验补 `workspaceId`；新增/更新硬范围、迁移与验证测试；`pnpm typecheck`、`pnpm test`（233 files / 1342 tests）、`pnpm pwa:build` 通过；文档：`docs/20261223-Topic降级-Phase4.1d-Stage4-Contract收口与代码审核.md`、`docs/RELEASE-TOPIC-DEMOTION-PHASE4.md`。
- 2026-12-23：Topic 降级 Phase 4.1c——Topic 旧执行字段清理与代码审核：Core/协议移除 `Topic.displayNo/workspaceKey/activeTaskId/concurrencyPolicy` 与 `TopicConcurrencyPolicy`，PWA/CLI 同步；SQLite v38 删除 `topics` 4 个旧列并保留其余列/索引/行；legacy `TopicQueue` 不再读写 activeTaskId/concurrencyPolicy 并固定 Topic 串行 lane，`TaskRunner`/Session 创建不再依赖 Topic workspaceKey；审核修复 `TopicManagementService.createSession` 空 Topic 解析、Workspace-only `/session list`、`/list` `/status` `/stop` route-aware 任务列表、`main.ts` 已有 Route 回退旧 Topic、用户配额缺少 `listByWorkspace`、文件态 WorkTask 可选 topicId；`Topic.conversationKey` 明确留到 Stage 4 与自动建 Topic 一起清理；`pnpm typecheck`、`pnpm test`（233 files / 1348 tests）、`pnpm pwa:build` 通过；文档：`docs/20261223-Topic降级-Phase4.1c-Topic旧执行字段清理与代码审核.md`。
- 2026-12-23：Topic 降级 Phase 4.1b——领域/API 可选 `topicId` 与去占位写入：Task/AgentSession/Schedule/TaskProposal/WorkTask/TaskExecutionGrant/ConversationRoute/TaskLease 及其协议 View/Request/Response、Gateway snapshot/event 与 Core event payload 全部支持省略 `topicId`；Workspace/Team/TaskTree 新写入不再调用 `ensureUnfiledTopicId`，TaskQueue v2/Lease 与 TaskRunner 会话、metadata、report、事件、通信均支持 label-free；`TeamToolService` 委派不再强制继承/占位 Topic，`ScheduleService`/Proposal/WorkTask/Grant 可无 Topic 创建与派发；ConversationRoute 成为标签权威、`/tag clear` 写 NULL，Gateway Session 命令可按 Workspace-only route 创建/列出/复用 Session，user 文本命令按 route Workspace/Session 硬范围授权；SQLite schema 升至 v37 放宽 `leases.topic_id` 可空并保留 v35→v37 存量租约/列/触发器；新增/更新 workspace-only 提交、route 清标签、session、MCP、审批闭环、SQLite NULL 持久化测试。`pnpm typecheck`、`pnpm test`、`pnpm pwa:build` 通过；文档：`docs/20261223-Topic降级-Phase4.1b-领域API可选topicId与去占位写入.md`。
- 2026-12-23：SharedFolder 协同闭环——Topic 线落地 `workspaceWriteIntent`（`d5b5063`）后，SF 线在 `team_delegate_task` 为 Worker 子任务默认传入 `workspaceWriteIntent: 'personal-shared-folder'`，并允许 Coordinator 通过受控枚举显式请求 `workspace-root`（非法值由 parser 拒绝）；Coordinator/Integrator 根任务保持缺省/`workspace-root`；新增 `team-tool-service.spec.ts` 集成测试验证同 Workspace 根任务持锁时 Worker 子任务可 claim、第二个 `workspace-root` 任务仍 queued、根任务释放后恢复 claim，并覆盖默认/显式/非法写意图；同步 Flat MCP 与 Qoder 工具 schema 枚举；更新 `WORKSPACES.md`、协同对接文档与规划文档。`pnpm typecheck`、`pnpm test`、`pnpm pwa:build` 通过。
- 2026-12-23：Topic 降级 Phase 4.1a——SQLite schema v36 可空 `topic_id` 合同迁移：对 tasks/agent_sessions/schedules/task_proposals/work_tasks/task_execution_grants/conversation_routes 在事务内动态重建表，保留全部列/索引/触发器/存量行；Topic 引用触发器仅在 `topic_id IS NOT NULL` 时校验，ConversationRoute Session 触发器改为 Agent + Workspace 硬范围校验；新增 v35→v36 升级、旧数据读取、NULL topic 写入、悬空标签拒绝与重开恢复测试，schemaVersion 更新为 36；文档：`docs/20261223-Topic降级-Phase4.1a-SQLite可空topic_id合同迁移.md`。
- 2026-12-23：Topic 降级 Phase 3.3 收尾——PWA 新增独立 Proposals 页面：`ProposalsPage.vue` 以 Workspace / Team 为硬筛选主维度，支持状态与关键词筛选、Proposal 详情（Plan、验收标准、Task tree draft、审批与 WorkTask 物化状态）和物化重试，并可跳转 WorkTask 结果与 Approvals；导航增加 `proposals` 页签，API facade 导出 Proposal 列表类型；`pnpm --filter @she/pwa typecheck`、PWA tests、`pnpm pwa:build` 通过。
- 2026-12-23：Topic 降级 Phase 3.3 收尾——PWA Chat 切到 Workspace 主入口：`ChatPage.vue` 以 `activeWorkspaceId` + 可选 `tagTopicId` 为状态，新增 Workspace 选择/内联创建、按 Workspace 加载 Session、Workspace-only 提交与 `#/chat/<topicId>` legacy 深链兼容；`@she/pwa` API 补 `createManagedWorkspace` 与按 `workspaceId` 查询 Session，新增 `chat-scope.ts` 纯函数与测试；Gateway 新增 `/tag [<topic-id>|clear|list]` 软标签命令与 `tags` 帮助分类，仅替换 ConversationRoute 的 Topic 标签并保留 Workspace/Agent/Session；`pnpm typecheck`、`pnpm test`、`pnpm pwa:build` 通过；文档：`docs/20261223-Topic降级-Phase3.3-ChatWorkspace入口与Tag命令.md`。
- 2026-12-23：Topic 降级 Phase 3.3——Transcript/事件权限/UI/CLI 去 Topic：`TaskRepository.listByAgentSession` 直查（SQLite schema v35 索引），Transcript 不再先按 Topic 取候选；新增 `eventAuthorization(auth, input)` 按 Connector/Principal → Session → Task/TaskTree → Team → Workspace 授权，Task/Gateway 事件补 `workspaceId/teamGroupId/agentSessionId`，事件流支持 workspace/team/session 过滤与旧 `eventTopicAuthorization` 回退；删除直接交互提交 Topic active 门禁，Workspace-only 提交用隐藏 `topic-system-unfiled` 且 Session 复用/父任务校验优先 Workspace；`/v1/tasks` 与 `/v1/sessions` 支持 Workspace/Team/session 过滤；PWA Schedules/WorkTasks/TaskExecutionGrants 主筛选与创建目标切到 Workspace/Team（Topic 仅可选标签），Proposals/WorkTask API 支持 Workspace/Team；CLI `task submit --workspace`、`task list --workspace --team`、`session list --workspace`；`pnpm typecheck`、`pnpm test`（232 files / 1332 tests）、`pnpm pwa:build` 通过；文档：`docs/20261223-Topic降级-Phase3.3-Transcript事件权限UI与CLI去Topic.md`。SharedFolder 线协同检查：SF1.1–SF1.8/BL1.x 已在工作区与文档中；`workspaceWriteIntent` 已由 Topic 线落地，后续 SF 线已在 SF1.9 完成 `team_delegate_task` 接线与集成测试。
- 2026-12-23：SharedFolder 协同推进（TP3.1 后）：确定并落地 Workspace 任务路径 `/shared/<agentSharedId>/projects/<workspaceId>/tasks/<taskId>/{brief.md,inputs/,notes/,result.md,result/}`，无 workspaceId 时回退 `/shared/<agentSharedId>/tasks/<taskId>/`；新增 `personalTaskRoot`、扩展 `personalTaskDir` 与安全路径段校验，`main.ts` 将 `task.workspaceId` 传入 Team prompt / 文件交付提示，Flat MCP 与 Qoder 工具描述同步；`@she/client` 与 PWA 新增 `syncTeamSharedFolders`、SharedWorkspacePanel 的 Team 同步面板/逐 Agent 结果/personal 标记，`AgentGroupAuditEventView` 新增 `pending` 投影以在 Teams 审计页展示 `agent_group.shared_folders_pending_rebind`；新增/扩展 helper、prompt、audit、client 测试。`pnpm typecheck`、`pnpm build`、`pnpm vitest` 定向测试与 `pnpm pwa:build` 通过；Workspace 写锁与 Team personal folder 的显式 `workspaceWriteIntent` 合同已写入 `docs/20261223-协同-TopicPhase3.1-共享目录路径与写锁对接.md` 请 Topic 线配合。
- 2026-12-23：Topic 降级 Phase 3.1——TaskQueue v2：新增全局 scope-based `TaskQueue`，claim 不再遍历或要求 active Topic；同 `agentSessionId` 硬串行（waiting 占 Session 但不占 Workspace 写锁），per-Agent 并发/槽位预留沿用 `AgentWorkScheduler`，同 Workspace 活跃非 read-only 任务互斥，支持 `SHE_QUEUE_MODE=legacy` 回退 TopicQueue 与 `SHE_QUEUE_WORKSPACE_LOCK=0` 关锁；`TaskRunner` 支持无 Topic 行/跨 Topic Session 复用并写入 workspaceId 到 Session 与 prompt metadata；`AgentHostToolInvocationContext`/`TeamToolActorContext`/Runtime client/OpenCode/Qoder 透传 workspaceId，`team_delegate_task` 优先继承父任务或 actor workspace；Task 与 Gateway 事件携带可选 workspaceId；`WorkspaceService` 通过 `SharedWorkspaceService` 校验 shared-folder root 并在视图返回 `mountPath`；dry-run 新增 `v2_queue_claims`。新增 `task-queue.spec.ts`、worker v2/legacy 测试、SQLite v2 claim/回滚测试；`pnpm typecheck` 与全量 `pnpm test` 通过；文档：`docs/20261223-Topic降级-Phase3.1-TaskQueueV2.md`。
- 2026-12-23：Topic 降级 Phase 3.2——Schedule/Proposal/WorkTask/TaskExecutionGrant 范围迁移：Schedule 执行目标改为 Workspace/Team + 可选 Topic 标签，无 Topic 时迁移期落 `topic-system-unfiled`；Topic pause/archive 不再级联暂停 Schedule，新增/到点/`run-now` 均不要求 active Topic，显式 Schedule/WorkTask 派发越过直接交互提交的 Topic active 门禁；`TaskProposal` 新增 `teamGroupId/parentTaskId/rootTaskId`，`WorkTask` 继承并改用 Workspace/Team/TaskTree 复用校验，`TaskExecutionGrant` 新增 `teamGroupId/rootTaskId` 且授权检查改为 `different_workspace`/`different_team`/`different_task_tree`（仅无硬范围时回退 legacy `different_topic`）；Proposal/WorkTask/Grant/Schedule 查询 API、client 与 CLI schedule 入口支持 `workspaceId`/`teamGroupId`，`topicId` 仅作筛选标签；SQLite schema v33 为 `schedules` 增加 `team_group_id` 与索引；补齐 WorkTask 执行向标准 Task 透传 `workTaskId/workspaceId/teamGroupId/rootTaskId`，Proposal TeamGroup 默认进入 Approval routing context。新增/扩展测试覆盖无 Topic/archived-Topic Schedule 真实派发、Grant 硬范围、WorkTask 跨 Topic 同 Workspace 复用、查询过滤、v33 重开恢复与客户端参数；`pnpm typecheck`、`pnpm test`、`pnpm pwa:build` 通过；文档：`docs/20261223-Topic降级-Phase3.2-ScheduleProposalGrant范围迁移.md`。
- 2026-12-23：推进 M13 BL1.x 与 SF1.6 收口：新增 `SandboxBatchLifecycleService` 与 `POST /v1/sandboxes/batch-lifecycle`（restart/recreate、all/team/agents、busyPolicy skip/wait/force + confirmForce、bounded concurrency、全局批次锁与复用 `KeyedAsyncLock` 的 per-sandbox 互斥、逐项结果/失败隔离、`sandbox.batch_lifecycle.*` 审计事件）；recreate `refreshSharedMounts=true` 通过 `AgentSharedFolderService.planAgentMounts` 汇总 Agent 所有启用 Team 成员关系并保留非个人/跨 Team 挂载，随后随 broker.recreate 下发；start/restart 沿用 broker 的 model-proxy capability/token/sidecar 核验；新增 owner/admin 专用 `POST /v1/shared-workspaces/:id/share` 与 PWA 个人共享目录“共享（只读）”入口；PWA Sandboxes 页新增“重启全部/重建全部”对话框与逐项结果；补充跨 Team/多 Team shared mount 规划、批量生命周期与路由测试。`pnpm typecheck`、`pnpm test`（231 files / 1296 tests，含并行 Topic 线未提交 TP3.1 改动）、`pnpm pwa:build` 通过；跨主机/federation 仍仅保留 broker 内部 transfer/export fallback，不向模型暴露 `team_send_file`。
- 2026-12-23：实施 M13 SharedFolder/share2x 主路径（SF1.1–SF1.5、SF2.1）：新增确定性 per-agent shared folder（`agent-<16hex>-shared`，owner=Agent，自己的 sandbox rw、Team 成员 ro）、`AgentSharedFolderService` 与 TeamAgentProvisioning/AgentGroup 成员变更自动同步；忙碌成员默认 skip 并写 `agent_group.shared_folders_pending_rebind` 审计，新增 `POST /v1/shared-workspaces/team-sync` 重试且 16 挂载上限 fail-closed；broker 共享资源 owner/mount view 兼容 canonical Agent ID `sandbox:<name>:<kind>`；从 Team MCP 协议、工具定义、Coordinator/Worker 工具面、Qoder adapter、Team prompt 和 TeamToolService 移除 `team_send_file`（Coordinator 21 / Worker 9），消息与 prompt 改为 shared folder 路径指针和 `tasks/<taskId>/{brief.md,inputs/,notes/,result.md,result/}`；`/outbox` 保留用户 artifact 与 fallback。`pnpm typecheck`、`pnpm test`（226 files / 1267 tests）通过；BL1.x 一键重启/重建与 SF1.6 owner/admin/federation fallback 仍待后续。
- 2026-12-23：Topic 降级 Phase 2.2——ConversationRoute 收口：owner 与 user connector 分别按 raw/scoped conversationKey 读取同一路由权威；Topic 仅作软标签，归档不阻断路由；无 Topic 时经隐藏 `topic-system-unfiled` 占位（Phase 4 移除 NOT NULL 依赖）并派生 Workspace；`/session new|list|use|resume` 无 Topic 全链路通过；SQLite v32 新增 `agent_session_preferences(agent_id, workspace_id, session_id)`，`TaskSubmissionService` 与 `/session` 命令优先新键、fallback 旧 `topic_agent_session_preferences` 并继续双写；`resolveBoundConnectorRoute` 把路由上的 `topicId/workspaceId/agentSessionId` 透传给普通消息提交。`pnpm typecheck`、`pnpm test`（228 files / 1274 tests）通过；文档：`docs/20261223-Topic降级-Phase2.2-ConversationRoute收口与无Topic会话.md`。
- 2026-12-23：Topic 降级 Phase 2.1——新增 Workspace 实体与 SQLite v31（`workspaces` 表 + 7 类记录 additive `workspace_id` + 存量回填）；`WorkspaceService` 提供 CRUD、Topic 派生、幂等 backfill 与 shadow 对比；Session/Task/Schedule/Proposal/WorkTask/Grant/ConversationRoute 双写 `workspaceId`，旧 `topicId`/`conversationKey` 输入继续工作；新增 `/v1/workspaces` API、client 与 CLI `workspace list|get|create|update|migration-shadow`；`main.ts` 启动时执行回填并完成组合根接线。`pnpm exec tsc -b` 与定向测试（11 files / 114 tests）通过；文档：`docs/20261223-Topic降级-Phase2.1-Workspace存储与双写.md`。
- 2026-12-23：Topic 降级 Phase 1.2——新增真实 runtime 闭环测试 `apps/control-plane/tests/topic-team-runtime-e2e.spec.ts`：Coordinator 在 Topic A、TeamGroup 无 Topic、Worker 子任务落 `topic-system-unfiled`，Worker runtime 发 `permission-request`，通知经 Team Session 元数据唤醒 Coordinator runtime，`team_decide_permission` 批准后 Worker runtime 收到真实 interaction reply 并恢复完成；审批记录 `approved`、任务 `succeeded`。文档：`docs/20261223-Topic降级-Phase1.2-真实Runtime闭环.md`。
- 2026-12-23：Topic 降级 Phase 0/1——冻结 Workspace/Topic 边界、单可选主标签、旧输入兼容合同与 `__unfiled__` 占位策略；新增只读 `GET /v1/admin/topic-migration-dry-run`（client + CLI `store topic-migration-dry-run`）与 `legacy_topic_reads`/`missing_workspace_id`/`legacy_queue_claims` 诊断计数；A2A/Team Session/Coordination/审批唤醒/Federation 去 Topic 强依赖，新增 Session `metadata.teamGroupId` 映射、`hasTeamSession` 字段和跨 Topic/无 Team Topic 测试。`pnpm typecheck`、`pnpm test`（223 files / 1251 tests）通过；Phase 1 真实 runtime 端到端仍待补。
- 2026-12-22：实施 M11.6/M11.7 与 M11.4 兜底：SQLite v30 新增 `task_waits` 持久化等待登记；Task 状态机新增 `ready` 与 `waiting_reply/approval/resource/job`；审批等待经 ApprovalService control observer 直接唤醒并释放 Agent 执行槽（保留 per-Session 锁与 Session 占用），回复等待将 task 提升为 ready 并经 `resolveResumePrompt` 在原 Session 恢复；response 命中等待时以 `control` delivery class 处理，不再二次投递 mailbox LLM turn；`CommunicationDeliveryWorker` 在 Session 被等待占用时释放 claim 不消耗重试次数；每 Agent 默认 5 个 queued 任务上限与 `agent_queue_full`/`retryAfterMs` 背压；`AgentWorkView`/通信 metrics 增加 waiting、wait 时长与 queueFull；`team_send_message` 对无 Team Session Worker 不再 deferred，直接返回 `no_active_team_session` skipped 并提示 `team_delegate_task`，`team_list_members` 拆分 `online/hasActiveSession/hasTeamTopicSession/busy`；`/approvals`、`/approve`、`/reject` 文字命令兜底 Grant 原因与审批。`pnpm typecheck`、`pnpm test`（220 files / 1212 tests）通过。M11.9 多 API Key 聚合仍待开发。
- 2026-12-22：实施 M11.8 通信治理：mailbox 同 recipient/session 批处理（默认 20 条/批、25ms 合并窗口、控制消息绕过）；持久化 wake/replyExpected/batchable 语义与 wake=false passive 投递；task.report 单一权威结果与重复协调消息抑制（communication.duplicate_suppressed）；CoordinationService per-thread/per-task 消息/字节预算与 agent-agent 回路保护及审计事件；team_list_messages after 游标/unreadOnly；mailbox 精简 Team context；`/v1/communications/delivery/status`、`/v1/communications/metrics`、PWA Teams 与 CLI `communications metrics|delivery` 观测。`pnpm typecheck`、`pnpm test`（219 files / 1190 tests）通过。
- 2026-12-22：实施 M11 P0 子集：Bash/permission action 归一化与 risk 修正（command 优先、shell 缺命令显式规则）；`she_team` MCP 自动放行与 mcpServer/mcpTool 透传；ApprovalRouting（policy/coordinator/owner + reason/grantId/detail）与 Coordinator inbox 唤醒通知；PWA Approvals/Authorizations Grant 提示与路由展示；ApprovalExpiryWorker 过期回送 reject/cancel 释放 runtime active prompt；per-AgentSession 串行锁接入 TaskRunner 与 CommunicationDeliveryWorker。`pnpm typecheck`、`pnpm test`（218 files / 1177 tests）通过。M11.4 Connector 渲染、M11.6 waiting/queue 控制通道、M11.8 通信治理、M11.9 Codex/Claude 多 Key 仍待后续。

- 2026-11-25：完成 T0.1–T0.8，M0 基线完成。`pnpm typecheck` 通过，`pnpm test` 7/7 通过。
- 2026-11-25：完成 T1.1–T1.3：core ports、事件 cursor 模型、InMemory repository、TaskService submit/list/cancel 与幂等测试。`pnpm test` 13/13 通过。
- 2026-11-25：读取 feishu4dsh 新评审文档；完成 T4.0 capability 对齐与评审回复；提前完成 T4.1 `@she/client` Unix-socket health/hello/command/interaction/events 与 fake server 测试。`pnpm test` 18/18 通过。
- 2026-11-25：新增产品愿景文档，确认 PWA 本地控制台、sandbox workspace 授权、gateway 多渠道与 Docker 跨平台边界；新增 M6 任务组。
- 2026-11-25：完成 T1.4：Topic 串行队列、TaskLease、heartbeat、owner 校验、过期恢复与并发 claim 测试；新增 `docs/QUEUE-LEASE.md` 与 JSDoc。`pnpm test` 25/25 通过。
- 2026-11-25：完成 T1.5：`node:sqlite` store、schema migration、Topic/Task/Artifact/Lease/Event repository、跨重启恢复测试；新增 `docs/STORE-SQLITE.md`。`pnpm test` 29/29 通过。
- 2026-11-25：处理 feishu4dsh 第二轮反馈：新增 CardRenderIntent、commandResult.renderIntents、部署命名约定与发布矩阵；完成 T1.6 TaskRunner + fake agent adapter 端到端闭环；task_requests 迁移 v2。`pnpm test` 36/36 通过。
- 2026-11-25：完成 T4.1a：`pnpm pack:public` 脚本、golden fixtures、tarball 校验与 `docs/PUBLISHING.md`；已生成并记录 protocol/client tarball。
- 2026-11-25：完成 T4.1b：control-plane Unix-socket HTTP server、health/hello/command/interaction/snapshot/events、NDJSON、cursor_expired、bearer auth、默认命令服务与 CLI entrypoint；新增 `docs/CONTROL-PLANE-SERVER.md`。`pnpm test` 45/45 通过。
- 2026-11-25：完成 M2 T2.1–T2.4：OpenCode HttpApi client、AgentAdapter、permission 基线、async prompt 事件映射、报告校验、TaskRunner 组合测试；新增 `docs/OPENCODE-ADAPTER.md`。`pnpm test` 49/49 通过。
- 2026-11-25：完成 M3 T3.1–T3.5：broker daemon、DockerRuntime/CLI、固定 sandbox 路径、registry/audit、inbox/outbox 路由与 symlink 防护、SandboxBrokerClient 与 Unix-socket 集成测试；新增 `docs/SANDBOX-BROKER.md`。`pnpm test` 52/52 通过。
- 2026-11-25：完成 M4 SHE 侧：`SheGatewayBridge`、命令/交互/RenderIntent/task event 转发、approval/file intent 契约测试、feishu4dsh 接入指南与 secretary 迁移/回滚文档。`pnpm test` 54/54 通过。feishu4dsh 仓库实际 patch 与真机验收列为 T4.6。
- 2026-11-25：完成 M6 T6.1–T6.2：Vue 3 + Vite PWA、manifest/service worker、本地 127.0.0.1 host、/v1 反向代理、health/snapshot 只读 Dashboard 与 Tasks 表；新增 `docs/PWA.md`。
- 2026-11-25：完成 T6.2a：GitHub Pages PWA 部署工作流、相对 base、首次使用向导、companion URL 配置、CORS/PNA 支持。Pages 静态页面可安装并可连接本地 `127.0.0.1:8787` companion。
- 2026-11-25：完成 T6.3a：PWA 增加 `/broker/v1/*` 代理、Sandboxes 只读列表/status/按需 stats、broker 离线提示；补充 PNG 192/512 安装图标。
- 2026-11-25：完成 T6.4a：PWA Install & Doctor 页面、companion `/api/jobs` 白名单任务、环境检查/依赖安装/构建/测试和实时 NDJSON 日志；修复离线状态下导航看起来无响应的问题。
- 2026-11-25：响应 feishu4dsh integration 建议：`@she/gateway-sdk` 纳入公开包；发布 GitHub Release tarball `v0.1.0-packages.1`；补充 tarball + pnpm overrides/`blockExoticSubdeps:false` 消费说明与 SHA；完成 Release URL 安装 smoke test。
- 2026-11-25：新增 ADR-0001，确定 stable companion + updatable core + versioned protocol 分层；M7 任务组建立。
- 2026-11-25：完成 T7.2/T7.3：抽出 `apps/companion`，新增 companion-api v1、`/api/version`、`/api/capabilities`、`/api/core/status`，新增 `run-core` 参考入口与 release manifest 生成器；新增 `docs/COMPANION-CORE-CONTRACT.md`。
- 2026-11-25：完成 T6.4b：install 前强制 preflight；Node/pnpm 版本 fail 阻断；新增 `/api/preflight`、实时检查事件和 `docs/ENVIRONMENT-BOOTSTRAP.md`。
- 2026-11-25：新增 ADR-0002 与 T6.4d：SHE 不执行/不请求 root；preflight 检查 uid 与 Docker rootless 状态；Docker 组权限标记 root-equivalent warning；需要 root 的安装只展示方法。
- 2026-11-25：完成 T6.4c1：新增用户级 `bootstrap-user.sh`/`.ps1` 与 companion `bootstrap` job；仅用户目录安装 pnpm，不执行 sudo，不安装 Docker；PWA 增加“用户级环境准备”按钮并复跑 preflight。
- 2026-11-25：完成 T7.4：esbuild core bundle、`run-core` 双服务启动、release manifest、`install-core-bundle.sh` 用户级版本目录与 current/previous；bundle 实际启动与 socket health 验证通过。
- 2026-11-25：完成 T7.5/T7.6：companion core supervisor、manifest 检查、staging/SHA 校验、停止/切换/启动/health check/自动回滚；PWA 增加 core 启停、版本、更新检查和实时更新日志。成功更新与失败回滚均已实测。
- 2026-11-25：发布 core bundle `v0.1.0-core.1`，提供 `release-manifest.json` 与 `she-core-0.1.0.tar.gz`；PWA 默认 manifest URL 指向该 Release。
- 2026-11-25：完成 T6.4c2/T7.7：companion bundle 构建、checksum-verified 用户级安装器、manifest、PWA 下载入口与 companion 自身升级边界；安装后 companion 实际启动和 PWA 静态/API smoke test 通过。
- 2026-11-25：完成 T6.4c3：PWA 增加 `start.bat`/`start.ps1`/`start.command`/`start.sh` 一键 launcher；从 Release 下载 manifest/bundle、校验 SHA、安装 companion、启动并打开页面；实测 start.sh 完整链路通过。
- 2026-11-25：完成 T6.4e：companion `/api/packages` 与 PWA Packages 页面，展示 companion/core/Node/pnpm/Docker 状态，并接入 launcher、core 更新和用户级 pnpm 准备入口。
- 2026-11-25：完成 T6.6a：control-plane worker（OpenCode adapter）、task.agent_event 持久化、gateway agent.delta 映射、PWA Chat 实时对话/任务布置；fake OpenCode worker smoke 通过。
- 2026-11-25：完成 T6.6b：PWA Settings 编辑 worker/OpenCode/workspace/model/poll/lease 配置，写入 0600 worker.json；companion 启动 core 时注入 SHE_* 环境变量；保存并重启 core 后 worker 实际执行任务成功。

- 2026-11-26：完成 T6.9 首版：companion 只读扫描本机 AI agent 进程/端口/cwd/配置目录，新增迁移计划与 `agent-migrate` allowlisted job；PWA 增加 Agent Migration 页面，可勾选服务、配置 new/reuse workspace、`/legacy` 只读、凭据目录只读挂载、镜像/网络/资源；broker 增加受约束 host mount 与 command 支持，自动回滚本次已创建 sandbox。`pnpm test` 61/61 通过。

- 2026-11-26：改进 preflight 信息质量：新增 requirement/feature/remediation 字段，区分 required toolchain 与 sandbox/Docker 能力；Docker 缺失时显示 `sandboxReady=false`、具体原因和平台安装指引；bootstrap/doctor 的 job 即使退出 0 也显示 warning 数量，避免“succeeded”被误读为全部能力就绪。

- 2026-11-26：完成 T6.4f：Packages 扩展为 12 项依赖目录，新增 Node/pnpm/git/bash/curl/tar/SHA-256/Docker/OpenCode 等状态、用途、requirement、平台化安装命令、复制按钮和官方文档链接；补齐 `docs/PACKAGES.md`。

- 2026-11-26：优化 Install & Doctor 信息架构：Core 未安装时在 Dashboard、Core 卡片和 Packages 中提供明确“安装 Core”按钮；启动/停止/重启按钮在未安装时禁用；将“安装依赖/构建 PWA/构建 TypeScript/运行测试”移入“仅源码仓库使用”的开发者工具折叠区，并明确正常安装用户无需执行。

- 2026-11-26：完成 T6.3b：control-plane 新增 `GET /v1/agents` 与 `SheClient.agents()`，返回 OpenCode `/api/info` health、worker 配置、凭据文件路径（不返回内容）和 workspace realpath/r-w-x/readOnly/leafAuthorized 只读视图；PWA 新增 Agents 页面。

- 2026-11-26：T6.8 部分完成：新增 companion `/api/platform` 平台探测（OS/arch/Node/shell/uid/WSL/Docker mode）与 Linux/macOS/Windows 支持矩阵；Install & Doctor 新增平台能力卡片，明确 verified / implemented-unverified / design-only / unsupported；新增 `docs/PLATFORM-SUPPORT.md`。

- 2026-11-26：T6.5 首版：新增 companion workspace 授权注册表 `~/.config/she/workspaces.json`（0600）与 `/api/workspaces` CRUD；校验 realpath、叶子目录、root/home/系统路径、r/w 权限；PWA 新增 Workspaces 页面。实际只读强制仍由 broker host mount 执行；Agent Migration 与 worker 绑定授权 ID 列为后续。

- 2026-11-26：修复 companion 版本与 root/core 耦合导致的 launcher 不更新问题：companion bundle/manifest 改用 `apps/companion/package.json` 版本，升级到 0.2.0；launcher 默认 Release tag 更新为 `v0.2.0-companion.1`；PWA 增加最低 companion 版本提示；service worker 对导航和 start.* 改为 network-first，避免缓存旧 launcher。

- 2026-11-26：发布 companion 0.2.1，修复 127.0.0.1 本地 PWA 与 Pages 版本割裂：start.* 和 manifest 使用 no-cache，service worker 对导航/launcher 使用 network-first；launcher 默认 tag 与最低 companion 版本同步更新。

- 2026-11-26：完成 T7.8：新增 companion supervisor（退出码 75 重启、20 秒启动窗口、pending rollback）；PWA Settings 显示 companion 版本并支持页面内重启/停止/检查更新/安装并重启；更新仅接受 SHE GitHub Release manifest，校验 SHA-256，非 supervisor 模式禁用。实际验证 0.3.0→0.3.1 更新成功、故意启动失败回滚到 0.3.0。

- 2026-11-26：完成 T6.5 迁移绑定：Agent Migration 的 reuse/legacy 来源必须选择 Workspaces 授权 ID；reuse 要求 read-write，new+/legacy 可用 read-only；计划与迁移记录保存 workspaceAuthorizationId；broker 继续二次校验并强制只读。PWA 迁移面板改为授权下拉选择。

- 2026-11-26：完成 T6.10：新增 `/api/autostart` 与 Settings 登录自启动开关（Linux systemd --user/XDG、macOS LaunchAgent、Windows Startup）；安装版 companion 检测 `sourceCheckout=false` 并隐藏/阻断源码安装/构建/测试 job；Docker 安装指引按 Ubuntu/Debian/Fedora/Arch/macOS/Windows 生成具体命令。

- 2026-11-26：T6.7 首版：新增 `/api/gateway` 与 PWA Gateway 页面；配置仅保存 loopback adapter health URL，显示 control-plane gateway.v1 状态与 adapter health；明确飞书 secret 由 feishu4dsh 持有。

- 2026-11-26：T6.6 首版：TaskRunner 成功任务自动生成 Markdown report artifact（workspace/.she/reports），写 artifact repository 与 artifact.created 事件；control-plane 新增 artifact list/download API；PWA Chat 显示报告下载链接。

- 2026-11-26：修复 core update `version already installed`：Core 更新安装增加 `--force`，安装失败自动回滚；新增 control-plane `/v1/admin/shutdown` 与 companion 外部 core 检测，停止/重启可重新接管遗留 core；core 升级 0.2.1，companion 升级 0.3.6。

- 2026-11-26：完成 T6.11：Packages 增加 Sandbox 镜像下拉（Node/Ubuntu/Debian/Alpine/Python + 自定义）、默认网络/CPU/内存/PIDs、本机镜像检测与 `docker pull` 提示；Agent Migration 自动读取默认值；Packages 卡片等高并支持内部滚动；Chat 增加单 worker 限制提示。

- 2026-11-26：完成 T6.12：preflight 增加 systemd --user、linger、Companion 登录自启动、OpenCode health 和已配置 feishu4dsh health；环境摘要新增 headless persistence 状态和修复入口；新增 `docs/HEADLESS-PERSISTENCE.md`。

- 2026-11-26：T6.13：Sandboxes 页面新增新建表单并调用 broker `POST /v1/sandboxes`；Agent Migration 镜像改为 Packages 预设下拉+自定义；补充 `/legacy`、凭据只读、bridge/none、启动命令和资源建议说明。

- 2026-11-26：T6.14/T6.15 首版：修复 PWA 启动命令引号解析；Sandboxes/Agent Migration 增加 CPU、memory、PIDs、bridge/egress、启动命令和镜像解释；Settings 明确 worker 在 core 宿主进程、不在 sandbox，并增加 Chat 快速验证入口；新增 `/api/feishu4dsh` 只读前置检查和 `feishu4dsh-install` 受控 dsh 插件安装 job；Gateway 增加安装/连接清单，明确安装插件不等于 SHE 已接通飞书（T4.6 仍待完成）；新增 `docs/AGENT-RUNTIME-RECIPES.md`。

- 2026-11-26：修复 worker 状态和 OpenCode 连接发现：TaskRunner 增加 `onClaim`，worker 在任务 claim 后立即显示 `running`；companion 新增 OpenCode `--service` state 文件发现（URL/health/凭据路径，不返回密码），旧默认 `49375 + ~/.config/opencode/service.json` 自动跟随当前 live service（如 49374）；Settings 增加检测状态和“使用检测到的服务”；Chat/Tasks 显示 task 失败详情；Core 启动/重启按 control-plane + broker health 给出真实成功/失败结果。发布 core 0.2.3 与 companion 0.4.9。

- 2026-11-26：完成 sandbox agent 安装与命令执行首版：broker 新增 `sandbox.exec` capability、`POST /v1/sandboxes/:name/exec`、固定容器 HOME/PATH/NPM prefix、超时/输出截断与审计；PWA Sandboxes 增加 Agent recipe 创建时 bootstrap（OpenCode/dsh/Hermes/Pi，固定版本）、卡片内“安装 Agent / 验证 / 执行命令”；安装写入 `/home/agent/.local`，不修改只读 rootfs；新增 `apps/companion/sandbox-agent-recipes.mjs`。发布 core 0.3.0 与 companion 0.5.0。

- 2026-11-26：完成 SHE 内置 Feishu gateway 首版，不再默认依赖 dsh/feishu4dsh：新增 `apps/feishu-gateway`（官方 Lark SDK WebSocket + `@she/client`），companion 新增 `/api/feishu/gateway/status|config|start|stop`，PWA Gateway 支持 App ID/Secret 0600 配置、连接/停止、allowlist 和日志；支持 `/she` 文本命令与 task accepted/completed/failed 回传；修复 start.sh/start.ps1 固定旧 tag 和 PWA update manifest 固定旧 Release 的问题，launcher/更新检查改为 `releases/latest/download`。发布 companion 0.6.0。

- 2026-11-26：Agent 版本管理首版：Sandbox agent 版本可手填；新增 registry 版本解析（精确存在则使用，不存在回退最新稳定版，网络不可用时标记未验证）；新增 `~/.config/she/agent-versions.json`（0600），每个 agent 保留最近 5 个成功安装版本；Agent 安装改为版本目录 `/home/agent/.agents/<agent>/<version>` + current symlink；新增 `docs/SANDBOX-LIFECYCLE.md` 说明 stop/start/restart/destroy 与 workspace 关系；Sandbox 选择器改为 Agent/系统镜像一级、版本/镜像二级。

- 2026-11-26：完成 Agent 版本管理：手填版本 + registry 校验 + 不存在回退 latest + 成功版本注册表（每 agent 最近 5 个）；安装改为 `/home/agent/.agents/<agent>/<version>` 多版本目录；OpenCode 内置推荐版本加入 2.4.2；Sandbox 创建/安装选择器两级化；新增 `docs/SANDBOX-LIFECYCLE.md`。发布 companion 0.7.0。

- 2026-11-27：OpenCode v2 安装包切换为 `@opencode/cli`，解决 2.4.2 版本校验找不到的问题；Settings 检测新增 `/api/model` 模型列表和一键填入 provider/model；重新检测显示 url/health/model count；发布 companion 0.7.1。

- 2026-11-27：修复 Docker `--mount` 生成非法裸 `rw` 导致 sandbox 创建必然失败的问题；新增 `buildDockerRunArgs()` 回归测试，并用本机 rootless Docker 完成真实容器挂载/读写验证。sandbox 临时目录改名为 `scratch/`，与用户项目 workspace 分离；Sandboxes 创建表单支持选择 Workspaces 授权目录并显式挂载为 `/workspace`。发布 companion 0.7.2 / core 0.3.1。新增 feishu4dsh 复用与分工建议文档；当前 feishu4dsh 主分支没有扫码 onboarding，扫码能力建议由 feishu4dsh 侧实现。

- 2026-11-27：Companion 更新分层：新增稳定 `she-launcher.mjs`，start.sh/start.ps1 变为薄 bootstrap；新增跨平台 Node companion installer，去掉页面更新对 bash installer 的依赖并开放 Windows 页面内更新；launcher 负责首次安装、75 重启和启动失败回滚；自启动指向稳定 launcher。发布 companion 0.7.3。

- 2026-11-27：修复 GitHub Pages 跨源访问本地 companion 全部 offline：移除读请求中非 CORS-safelisted 的 `cache-control` 请求头，companion CORS 允许头补齐 cache-control/pragma，代理 503 也返回 CORS；PWA 增加全局连接诊断、本地网络权限提示和恢复默认地址按钮。发布 companion 0.7.4。

- 2026-11-27：修复 Chat 任务成功但看不到 OpenCode 最终回复：确认真实 OpenCode 2.3.2 后端会产出 agent.delta + report artifact；PWA 在 task.completed 或 snapshot 发现 succeeded 时刷新 artifacts，未收到实时 text delta 则从 report artifact 回填最终回复，并显示明确诊断。发布 companion 0.7.5。

- 2026-11-27：核查 feishu4dsh R71 `gateway.v1` 薄适配：基础命令/卡片/事件/cursor 契约兼容；SHE 发布 `v0.1.0-packages.2`，`@she/client` 0.1.1 公开 artifacts/downloadArtifact 并增加 feishu4dsh consumer 契约测试。剩余跨仓库需求为 feishu4dsh 接入 artifact 下载与 Feishu sendFile/群聊审批，以及真机闭环。

- 2026-11-27：修复 companion 更新通道被仓库级 GitHub latest 抢占的问题：发布 `v0.1.0-packages.2` 后 `releases/latest/download/companion-release-manifest.json` 变 404，旧 launcher fallback 导致新安装停留在 0.7.2。改为 Pages 独立 `companion-release-manifest.json` + manifest 内绝对 release URL；start.sh/start.ps1 去除版本/tag 硬编码；launcher 优先使用绝对 bundle URL。发布 companion 0.7.6。

- 2026-11-27：修复 companion Pages channel manifest 被 launcher 旧 URL 校验拒绝的问题；发布 companion 0.7.7。start.sh/start.ps1/launcher/PWA 更新检查统一走 Pages `companion-release-manifest.json`，不依赖 GitHub 仓库级 latest。

- 2026-11-27：Sandbox 镜像源下拉：Packages、Sandboxes 新建表单和 Agent Migration 支持 Docker Hub 官方源、DaoCloud、1ms.run、1Panel 镜像代理；Docker Hub 镜像引用按所选源重写，其他 registry 保持原样。SHE gateway.v1 新增 `POST /v1/messages`、`@she/client.message()`、直接命令（`/help`、`/list`、`/status`、`/submit`、`/cancel`、`/stop`）及 `/she` 兼容别名；普通消息以 conversation 路由到独立 topic/session，按 idempotencyKey 去重。新增 SHE 侧实施单与 feishu4dsh 侧复核单；feishu4dsh 需补充 `GatewayMessageResult.taskId/topicId` 到任务 RenderTarget 的关联后联合真机验收。

- 2026-11-27：修复部分网络环境下网页 companion/core 更新报 `fetch failed`：Node fetch 失败时自动回退系统 `curl` 下载 manifest/bundle，并在两者都失败时返回带 URL、fetch cause 和 curl stderr 的可操作错误。launcher/start.sh 分层不变：start 脚本仅首次安装/恢复，日常 companion 更新继续由页面触发、launcher 重启和回滚。

- 2026-11-27：将 companion launcher 对齐 assignment-assistant 的 `稳定 launcher + 启动时检查更新` 模型：launcher 默认每次启动读取 Pages channel manifest，停止状态下用 curl fallback 下载/校验/安装新 companion；`SHE_LAUNCHER_UPDATE_ON_START=0` 可禁用。这样正常重启 `she-companion` / 登录自启动即可发现发布版本，`start.sh` 仅首次安装、恢复或刷新 launcher artifact 时使用。已完成本地真实 launcher 更新测试：0.0.1 → 0.0.2、current 切换、supervised companion health OK。

- 2026-11-27：发布 SHE public packages `v0.1.1-packages.1`：`@she/protocol` 0.1.1（GatewayMessageRequest/Result）、`@she/client` 0.1.2（原生 message()）、`@she/gateway-sdk` 0.1.1；按 feishu4dsh R73 反馈准备类型/依赖收口，并写复核单要求其删除本地 SheGatewayMessageResult 镜像、切到正式 `@she/protocol` 类型与原生 client.message()。
- 2026-11-27：审核 companion bootstrap/更新闭环并修复：`start.sh`/`start.ps1` 增加 curl→Node fetch、Pages launcher 镜像和本地 launcher 降级；页面 companion 更新改为使用 manifest 的绝对 `bundle.url`，修复从 Pages 目录下载 bundle 得到 HTML 404 的问题；PWA build 生成 Pages launcher 镜像；launcher 启动更新默认开启。准备 companion 0.7.8 与 core 0.3.2 构建，补 start.sh fallback 与绝对 URL 回归测试；Vitest 124/124 通过。
- 2026-11-27：补充 companion 0.7.9 发布加固：manifest 的 bundle/launcher 增加 Pages `fallbackUrl`，launcher 和 companion server 在主 GitHub Release 下载失败后自动切换镜像并继续校验 SHA-256；Pages workflow 改为构建完整 companion channel，发布目录同时包含 manifest、launcher 和 bundle。start.sh/start.ps1 优先使用 launcher fallbackUrl，并缩短 GitHub launcher 下载超时。
- 2026-11-27：修正 Pages fallback 发布一致性：Pages workflow 不再重新构建 companion bundle，而是从 GitHub Release 下载与 committed manifest 对应的同一个不可变 bundle，并校验 bundle/launcher SHA-256；解决 0.7.9 中 GitHub Release bundle 与 Pages 重建 bundle 哈希不同导致主源校验失败的问题。准备 companion 0.7.10。
- 2026-11-27：companion 0.7.11 将稳定 channel 的 bundle/launcher 首选源切到 GitHub Pages 同源地址，GitHub Release 作为 checksum-verified fallback；Pages workflow 从 release 下载同一 bundle 以保持哈希一致，避免受限网络下 GitHub 下载长时间超时。
- 2026-11-27：完成宏观架构评审并新增 ADR-0005：明确稳定层是 launcher，companion + bundled PWA 是可更新 app shell，core 是高频业务运行时；start 入口改为本地 launcher 优先，只有首次安装/强制刷新才走网络 bootstrap，并补充回归测试。后续待确认 SHE_HOME 路径统一、app shell 职责收敛、内置 Feishu gateway legacy 化。
- 2026-11-27：执行 App Shell 架构调整：引入统一 SHE_HOME 路径解析（`apps/companion/paths.mjs`），start 脚本和 launcher 本地优先；新增旧布局安全复制迁移 API/CLI；内置 Feishu gateway 标记 legacy；新增 `/api/updates/status` 与 PWA 统一版本/SHE_HOME 管理入口。准备 companion 0.7.12 / core 0.3.3。Vitest 132/132 通过。
- 2026-11-27：companion 0.7.13 / core 0.3.4 将 core 更新也切到 Pages-first channel；core manifest 增加 bundle 主/备 URL，Pages workflow 同步 core bundle fallback；旧 manifest 继续兼容。准备发布。
- 2026-11-27：修复新 SHE_HOME 安装的 bin 选择：新安装固定 `SHE_HOME/bin`，仅 legacy app 使用旧 `~/.local/bin`；生成 `she` 与 `she-companion` 命令。准备 companion 0.7.14。
- 2026-11-27：修复 Sandbox Agent recipe 创建 bug：PWA 曾把“Agent recipe 在容器启动时安装并保持运行”提示文案写入 command，recipe 状态丢失时会作为 Docker 参数发送。新增 sandboxCommandForCreate() 统一解析命令、旧占位文案自动降级为 sleep infinity，并增加回归测试。准备 companion 0.7.15。Vitest 135/135。
- 2026-11-27：继续审核 Sandbox Agent recipe 生命周期，修复异步验证窗口固定 200s 短于 recipe bootstrap timeout（最长 300s）的问题；轮询改为 timeout+60s，并在超时后显示明确错误。准备 companion 0.7.16。Vitest 136/136。
- 2026-11-27：实测受限网络 Sandbox 镜像获取路线：Docker Hub 直连失败、1Panel Ubuntu 代理成功、ECR Public Ubuntu 成功、ECR Node/大镜像不稳定；新增可重复的 TUNA Ubuntu-base rootfs + docker import + TUNA APT + npmmirror Node 本地构建脚本 `scripts/build-sandbox-fallback-image.sh`，实测 fallback 镜像内安装 @opencode/cli@2.4.2 成功。新增文档 `docs/SANDBOX-IMAGE-FALLBACKS.md`，并给 sandbox 固定注入 npmmirror NPM registry。
- 2026-11-27：新增 Sandbox fallback 镜像预设与 core npm registry 注入；准备 companion 0.7.17 / core 0.3.5。实测 TUNA rootfs 本地构建镜像可重复，OpenCode 安装通过。
- 2026-11-27：整理 SHE 文件保存/清理/卸载策略：App/Core staging 下载包与解压临时目录自动清理，版本目录只保留 current + previous，pending 合并为单个 last-update.json；新增 docs/STORAGE-AND-UNINSTALL.md，明确 SHE_HOME 自定义安装和删除边界的 Docker/自启动残留。
- 2026-11-27：准备 companion 0.7.18，发布 staging/版本目录自动清理和 last-update 合并；新增存储与卸载文档。
- 2026-11-27：start.sh/bat 默认安装到脚本所在目录，兼容已有 XDG 安装；新增全局 SHE_HOME pointer 与 PWA 自动迁移/重启流程；新增 home-relocation 测试。准备 companion 0.7.19。Vitest 142/142。
- 2026-11-27：新增控制面/PWA/CLI 总体规划 `docs/CONTROL-SURFACE-AND-CLI-ROADMAP.md`：定义 Agent registry、Task target、durable Schedule → Task、PWA Console 信息架构、`she` CLI JSON/NDJSON 契约和 MCP/AI 工具面；本轮只做规划，不改变运行时代码。
- 2026-11-27：完成 Topic 中心全局管理模型规划：Topic 作为项目容器，新增 ConversationBinding、AgentSession、Task target/lane、Schedule、Agent registry；明确 PWA Topic 详情页、Agent/Sandbox/Session/Task 跨视图、CLI 资源命令和 SQLite 迁移方向。新增 `docs/TOPIC-CENTRIC-MANAGEMENT-MODEL.md`，并串联现有多 agent/worker/control-surface 文档。本轮只做规划。
- 2026-11-30：新增 Topic 中心全局迭代双轨计划与首批需求单：Topic/ConversationBinding/AgentSession、Task target/lane、PWA 管理工作台。确定 Workstream A 架构迭代 + Workstream B 现场反馈穿插流程；开始执行 A1–A4/B1–B4 基础模型切片。
- 2026-11-30：执行 Topic 中心 A/B 基础切片：`@she/core` 新增 ConversationBinding、AgentSession、Topic 管理字段、Task target/source 字段；SQLite v3 迁移新增 bindings/sessions 表与 topic/task 列；InMemory/SQLite repositories 完成并测试；TaskService 支持显式 topicId 与 target。Vitest 42 files / 147 tests 通过；协议 API/PWA 接入留待下一阶段。
- 2026-11-30：完成 Topic 只读管理链路：`@she/protocol` 增加 Topic/Binding/Session views；control-plane 新增 `/v1/topics`、topic detail、bindings、sessions；`@she/client` 增加 topics/topic/topicSessions/topicBindings；PWA 增加 Topics 页和 Topic 详情基础展示；新增只读 `she` CLI（status/topic/session/task/agent/sandbox）。Vitest 44 files / 150 tests。
- 2026-11-30：准备 companion 0.7.20 / core 0.3.6：发布 Topic 只读 API、PWA Topics 页、只读 she CLI 和 SQLite v3 基础模型。
- 2026-11-30：修复 sandbox 创建时 Docker 镜像拉取被固定 20s 超时误杀：broker 现在先显式 pull（默认 600s，可 SHE_DOCKER_PULL_TIMEOUT_MS 覆盖），再 docker run --pull=never；错误详情携带 stderr 尾部。新增 fake docker 回归测试。准备 core 0.3.7。
- 2026-11-30：澄清 Sandbox 表单三层语义（agent/system、镜像预设、镜像源），并为 `she-sandbox-node:24.04` 标记 localOnly，避免被镜像源错误重写；PWA 显示本地镜像说明并禁用镜像源选择。补回归测试。
- 2026-11-30：准备 companion 0.7.21，发布 Sandbox 表单语义澄清和 localOnly fallback 镜像处理。
- 2026-11-30：新增 Update Center：将 App Shell/Core/PWA/launcher 的检查与更新操作集中到 Install & Doctor，Settings 只保留连接、生命周期、worker、sandbox、SHE_HOME 和 autostart；新增 sandbox image pull NDJSON 进度流、PWA 拉取日志和 elapsed、Agent bootstrap 卡片状态。Docker pull 改为无总时长限制、仅 120s 无输出 stalled 检测（可配置 SHE_DOCKER_PULL_STALL_TIMEOUT_MS）。
- 2026-11-30：准备 companion 0.7.22 / core 0.3.8：发布 Update Center、sandbox image pull NDJSON 进度、stall-only timeout 和 Agent bootstrap 状态。
- 2026-11-30：准备 companion 0.7.23 / core 0.3.9：Topic/Binding/AgentSession 写 API，PWA Topic 管理动作（创建/编辑/归档、绑定、session 生命周期），CLI 写命令与 companion PATCH CORS。Vitest 45 files / 160 tests。
- 2026-11-30：准备 companion 0.7.24 / core 0.3.10：Sandbox OpenCode 自动启动、loopback agent port、运行时 host/sandbox Agent Registry、Chat Agent/Session 选择、Task target 路由、AgentSession externalSessionId 复用，以及时间有序 ID 生成修复。Vitest 47 files / 170 tests。
- 2026-11-30：准备 companion 0.7.25 / core 0.3.11：per-session/per-agent/parallel lane、同 AgentSession 并发屏障、多 claim loop worker、Settings worker concurrency、Sandbox 卡片一键跳转 Chat。Vitest 48 files / 174 tests。
- 2026-11-30：准备 companion 0.7.26 / core 0.3.12：SQLite v4 persistent Agent Registry、host/sandbox 实例持久化、enable/disable/rename、单 sandbox 单 primary agent 约束、Agent health API 与 PWA/CLI 管理。Vitest 48 files / 176 tests。
- 2026-11-30：准备 companion 0.7.27 / core 0.3.13：Task detail/event timeline、cancel/retry、运行中任务协作取消、Per-task AbortSignal、EventStore aggregate 查询、PWA Tasks 管理视图与 CLI task cancel/retry。Vitest 50 files / 182 tests。
- 2026-11-30：准备 companion 0.7.28 / core 0.3.14：Agent diagnostics API/PWA 面板/CLI、OpenCode model 列表、credential/endpoint 检查、sandbox 使用自身 model 配置、配置排障文档。Vitest 50 files / 182 tests。
- 2026-11-30：准备 companion 0.7.29 / core 0.3.15：WP6 Schedule → Task 首版——SQLite v5 schedules/schedule_runs/scheduler_leases、once/interval/cron + IANA timezone、missedRunPolicy、leader lease、occurrence 幂等、run history、标准 Task 派发与 scheduleId、PWA Schedules 页面、CLI schedule 管理，以及 scheduler health。Vitest 53 files / 199 tests。
- 2026-11-30：准备 companion 0.7.30 / core 0.3.16：全局优化 Wave 1——Topic 状态一致性、Schedule 自动暂停、agent.prompt capability 校验、Schedule run Task 状态聚合、PWA 分组导航/hash 深链、页面感知刷新、Settings dirty 保护、列表 limit/offset、snapshot 上限、Topic 列表 N+1 修复。Vitest 54 files / 206 tests。
- 2026-11-30：全局优化 Wave 2 基础实现：PWA 新增 Dashboard/Topics/Tasks/Agents 页面模块、共享 route/format、页面自加载数据；App.vue 降至约 2880 行；control-plane 拆出 http/errors、http/respond、http/validation；server.ts 降至约 1085 行；新增架构 import 边界测试与 docs/ARCHITECTURE.md。
- 2026-11-30：准备 companion 0.7.31 / core 0.3.17：PWA Page 模块化基础（Dashboard/Topics/Tasks/Agents 独立数据加载与路由）、control-plane HTTP errors/respond/validation 模块、architecture import boundary tests、docs/ARCHITECTURE.md、Schedule 页面实时刷新。Vitest 55 files / 212 tests。
- 2026-11-30：全局优化 Wave 3 基础：SQLite repository 按 aggregate 拆分（sqlite-store 1274→144 行），Task/Schedule 列表改为 SQL LIMIT/OFFSET，Session/Task summarizeByTopic 聚合消除 Topic 列表全表扫描；PWA API 拆出 http/core 并保留 api.ts facade；新增 API/repository 架构边界测试。
- 2026-11-30：准备 companion 0.7.32 / core 0.3.18：SQLite aggregate repositories、SQL 分页、Topic 聚合统计、PWA API http/core 分域、架构边界测试扩展。Vitest 55 files / 215 tests。
- 2026-11-30：control-plane routes 模块化：新增 routes/types、topics、tasks、agents、schedules，server.ts 约 1085→679 行；新增 route 不得依赖 server 的架构测试；记录临时 GitHub deploy key 事件并新增 docs/CREDENTIAL-OPERATIONS-LOG.md、SECURITY.md 明确授权规则。Vitest 55 files / 216 tests。
- 2026-11-30：准备 companion 0.7.33 / core 0.3.19：control-plane routes 模块化、凭据操作事件记录与强制授权规则、route 边界测试。Vitest 55 files / 216 tests。
- 2026-11-30：SQLite 增加 integrityReport 与 /v1/admin/store-integrity、CLI store integrity；新增 ADR-0003 明确 UnitOfWork/事务执行器设计，拒绝 naive BEGIN/COMMIT；PWA API 拆出 broker 域。Vitest 55 files / 218 tests。
- 2026-11-30：准备 companion 0.7.34 / core 0.3.20：store integrity 诊断、ADR-0003 UnitOfWork 设计、PWA broker API 分域。Vitest 55 files / 218 tests。
- 2026-11-30：SQLite 实现 SqliteDatabaseExecutor（async mutex + AsyncLocalStorage transaction context），SqliteStore 实现 UnitOfWork；全部 repository 接入 executor；TaskService/TopicManagement/TaskSubmission/ScheduleService 接入事务；新增 commit/rollback、并发串行化、nested transaction、Task aggregate 回滚测试。Vitest 55 files / 221 tests。
- 2026-11-30：准备 companion 0.7.35 / core 0.3.21：SqliteDatabaseExecutor + UnitOfWork 基础实现、repository 全面接入 executor、事务回滚/并发/nested 测试、应用服务事务接入。Vitest 55 files / 221 tests。
- 2026-11-30：UnitOfWork 扩展至 TopicQueue/TaskLifecycle/TaskRunner；v6 trigger invariants；慢事务 stats/API/CLI；VACUUM INTO backup；v5→v6 migration test；control-plane artifacts/admin/gateway routes；PWA jobs/updates API 与 PackagesPage 拆出。Vitest 55 files / 225 tests。
- 2026-11-30：准备 companion 0.7.36 / core 0.3.22：UnitOfWork 全覆盖扩围、v6 triggers、慢事务观测、备份、v5→v6 migration test、剩余 route/API/Packages 页面拆分。Vitest 55 files / 225 tests。
- 2026-11-30：savepoint nested transaction；backup retention + offline restore；slow transaction stats；Event Inspector API/PWA；task lease + active lane summary；agent/event deep links；PWA jobs/updates/gateway/runtime/events API 分域；PackagesPage。Vitest 55 files / 228 tests。
- 2026-11-30：准备 companion 0.7.37 / core 0.3.23：savepoint、备份保留/恢复、慢事务、Event Inspector、lease/lane 可视化、agent/event deep links、API 分域与 Packages/Events 页面。Vitest 55 files / 228 tests。
- 2026-11-30：PWA 增加 sandbox start/stop/restart/destroy、preserveData 确认、workspace grant 使用情况；Workspaces 明确为可选用 Grant 而非全局 ACL；Agent Registry 增加 per-agent model/variant/effort 配置及 PWA/CLI 切换接口；broker SandboxView 暴露 workspaceMount。Vitest 55 files / 228 tests。
- 2026-11-30：准备 companion 0.7.38 / core 0.3.24：sandbox start/stop/restart/destroy PWA 操作、preserveData 删除确认、workspace grant 使用情况与语义澄清、per-agent model/variant/effort 配置及 CLI。Vitest 55 files / 228 tests。
- 2026-11-30：OpenCode adapter 将 model.effort 作为 variant fallback；补充 model thinking intensity 生效路径和测试。
- 2026-11-30：SandboxSpec 增加结构化 workspaceGrant，Broker SandboxView 使用 grant id/label 回溯，PWA 创建时发送 grant。
- 2026-11-30：准备 companion 0.7.41 / core 0.3.27：PWA 剩余页面拆分为 Chat/Sandboxes/Settings/Setup，API companion/admin/packages 域拆分，AgentModelSelector 统一模型列表/选择/variant/effort，Settings store 诊断与备份入口，worker effort 环境变量，新增 ADR-0006 model credential boundary。Vitest 55 files / 230 tests。
- 2026-11-30：Topic/Session 关联增强：Chat 支持 `#/chat/:topicId`、自动选择最近可复用 session、提交后回写 topic/session id；新增 Kimi Code、Qwen Code、ZCode ACP bridge recipes 与 chat-routable/install-only/bridge-only 能力标签；补充 Topic-Session 关系文档。
- 2026-11-30：新增 SQLite schema v7 `topic_agent_session_preferences`，TaskSubmissionService 在 reuse/resume 时优先使用持久化 preferred session；TopicDetailView/PWA 显示 preferred sessions；为 CreateTopic/Session 关系增加 trigger 与 integrity 检查。Vitest 55 files / 234 tests。
- 2026-11-30：实现 Qwen Code command-mode AgentRuntimeDriver：broker exec stdin（1 MiB）、stdio prompt staging、stream-json 解析、--session-id/--resume、health/diagnostics；sandbox agentRuntime 支持 http/command 两种模式；OpenCode 保持 HTTP runtime，Qwen Code recipe 变为可路由。Vitest 56 files / 238 tests。
- 2026-11-30：control-plane Agent Runtime 结构优化：抽出 `SandboxAgentRuntimeDriver` 契约与 OpenCode/Qwen Code driver 模块，manager 只保留 registry、registration、host runtime、routing 和 common diagnostics；新增 driver 不依赖 manager 的架构边界测试。Vitest 56 files / 239 tests。
- 2026-11-30：新增 dsh command-mode AgentRuntimeDriver（`dsh --profile headless` one-shot）与 `@she/agent-dsh`；driver 诊断增加 `supportsModelOverride`，明确 dsh 不支持 SHE model override；Hermes ACP 因 broker 缺少双向长连接 transport 暂保持 install-only。Vitest 57 files / 241 tests。
- 2026-11-30：PWA 模型配置合并为单一 Thinking effort 控件（model variants 存在时保存 variant，否则 effort fallback）；新增 `@she/credential-store` 文件后端与 `she credential set/list/remove`，目录 0700、文件 0600、atomic write、list 不返回 secret；补充 CREDENTIAL-STORE 文档。Vitest 58 files / 245 tests。
- 2026-11-30：新增 `@she/model-proxy` host-side credential proxy MVP：opaque capability、SHA-256 token 索引、TTL/撤销、path/model allowlist、host credential store 注入、响应流式回传和脱敏审计 metadata；新增 MODEL-CREDENTIAL-PROXY 原理与接入文档。Vitest 59 files / 247 tests。
- 2026-11-30：PWA Settings 增加“宿主模型凭据”入口与 companion `/api/credentials` API：可保存/更新/删除宿主 credential store 条目，列表只返回 metadata，secret 不回显、不写入浏览器持久存储；新增 companion credential helper 测试。Vitest 60 files / 249 tests。
- 2026-11-30：Control-plane 新增 model credential / model proxy capability admin API，client/CLI 支持 `proxy credentials/list/issue/revoke`；issue 返回一次性 opaque token，列表不返回 secret；credential metadata 从宿主 store 读取。Vitest 60 files / 251 tests。
- 2026-11-30：Model proxy 第二阶段：capability 0600 JSON 持久化（仅 token hash）、`maxRequests`/`maxRequestBytes` 额度、metadata-only JSONL audit、control-plane host proxy UDS 生命周期、`GET /v1/admin/model-proxy/status`、CLI `proxy status` 与 PWA proxy usage 只读状态；新增 `model-proxy` internal Docker network + `she-<name>-model-proxy` sidecar、bridge 脚本/镜像构建脚本与 ADR-0008。Vitest 60 files / 257 tests。
- 2026-11-30：Sandbox model-proxy 自动 capability 生命周期：`SandboxSpec.modelProxy`、broker→control-plane 私有 provisioner、sidecar capability token 0600 文件只读挂载与 Authorization 注入、registry 仅保存 capability id、destroy 自动 revoke；PWA 创建 model-proxy sandbox 时可选择宿主 credential/upstream/models/maxRequests。Vitest 62 files / 261 tests。
- 2026-12-01：全局结构/安全审计：修复 model proxy dot-segment path allowlist 绕过、allowedModels 空 body/非 JSON 绕过、hop-by-hop header 透传、credential backend 未处理 rejection；broker create 增加 registry/audit 失败统一 rollback；抽出 sandbox-model-proxy helper；新增 sandbox 内非 secret model-proxy binding 与 env、PWA sidecar/capability 状态展示；新增 docs/CODE-AUDIT-2026-12-01.md。Vitest 62 files / 265 tests。
- 2026-12-01：Model proxy capability 轮换：manager/admin API/client/CLI `proxy rotate`、broker `/model-proxy/rotate`、sidecar 每请求重读 token、token 文件 atomic rename + 目录挂载（避免 bind mount inode 固定导致轮换不可见）、PWA 轮换按钮与测试。Vitest 62 files / 268 tests。
- 2026-12-01：Model proxy 端到端健康探测：HostModelProxy `/health`、sidecar `/__she/health`（capability 文件 + host proxy 双检查）、broker `GET /model-proxy/health`、client/PWA 健康检查操作；PWA sandbox 卡片显示端到端 health。Vitest 62 files / 268 tests。
- 2026-12-01：Model proxy token 软预算：capability `maxTotalTokens`、JSON/SSE usage 提取（OpenAI prompt/completion + Anthropic input/output 兼容）、usage 持久化、达到预算后 429、PWA/CLI/API 展示与 `--max-total-tokens`。Vitest 63 files / 276 tests。
- 2026-12-01：Real Docker E2E：`scripts/e2e-model-proxy.mjs` + `pnpm e2e:model-proxy` 实测 internal network DNS、Unix socket bind mount、sidecar Authorization 注入、token 轮换、usage 记账和 health；修复 rootless Docker `--user` UID 映射导致 capability/socket 不可读，rootless 使用 container root，rootful 使用宿主 UID/GID。Vitest 63 files / 276 tests。
- 2026-12-01：Agent provider 自动配置：broker 新增 OpenCode `providers.she-proxy` 与 Qwen Code `modelProviders.openai` 非 secret 配置生成/合并、`autoConfigureAgent` 开关、`SandboxView.modelProxy.agentConfig` 状态、PWA 开关与状态展示；已有 OpenCode JSONC 保留不覆盖，dsh 标记 unsupported；real Docker E2E 验证 sandbox 内 OpenCode 配置生成。Vitest 63 files / 276 tests。
- 2026-12-01：PWA 独立 Model Access 页面：宿主 API key 新增/更新/删除、secret 不回显、多个 model-proxy sandbox 勾选分配、key usage 展示；control-plane capability `PATCH` rebind 保留 capability id/token/TTL/usage，broker `/model-proxy/assign` 原子切换 credential 并保持 sidecar token 不变；补充 proxy 延迟说明与 API key 分配文档。Vitest 63 files / 277 tests。
- 2026-12-01：修复 companion 0.7.44 无法升级到 0.7.47：0.7.47 bundle 漏打包 `credentials.mjs`，新进程启动即 `ERR_MODULE_NOT_FOUND`，supervisor 自动回滚。构建改为复制全部 companion runtime modules，新增 bundle 相对 import 解析校验与回归测试；bump companion 0.7.48；已发布 `v0.7.48-companion.1`、Pages manifest 上线，实测在线 bundle SHA 一致，0.7.44→0.7.48 升级 smoke 通过。Vitest 64 files / 282 tests。
- 2026-12-01：Model proxy 费用估算与 USD 软预算：新增 provider/model 价格表（`SHE_MODEL_PROXY_PRICES`，默认 `$SHE_STATE_HOME/model-proxy/prices.json`）、`maxEstimatedCostUsd`、持久化 `estimatedCostUsd`/`lastCostUsd`、PWA/CLI/admin status 展示、409/429 软预算语义说明与 real-Docker E2E 费用断言；新增 `docs/MODEL-PROXY-PRICING.md`。已发布 companion `v0.7.49-companion.1` 与 core `v0.3.33-core.1`，Pages manifest/bundle SHA 在线校验通过，实测从 0.7.44 经线上 manifest 升级到 0.7.49 成功。
- 2026-12-01：OpenCode provider 配置改为注释保留式 JSONC 合并：新增本地 JSONC parser 与局部文本编辑，支持 `//`、`/* */` 和尾随逗号；只更新 `providers.she-proxy` 与 SHE 管理的默认模型，保留其他 provider、未知字段和用户注释；畸形/重复关键属性保持原文件并标记 `preserved`。新增回归测试覆盖注释、尾随逗号、sparse config、幂等更新和非法 JSONC；real-Docker E2E 验证 assignment 后注释/未知 provider 保留；已发布 core `v0.3.34-core.1` 并校验 Pages bundle SHA。
- 2026-12-01：Model proxy 可观测性：新增 broker `GET /v1/sandboxes/:name/model-proxy/audit` metadata-only 生命周期历史（created/rotated/rotate-failed/credential-assigned），client/PWA API 与 Sandbox 卡片变更记录面板；Sandboxes 页面可见时每 30 秒自动刷新所有 model-proxy sidecar health；real-Docker E2E 验证 audit 事件顺序。已发布 companion `v0.7.50-companion.1` / core `v0.3.35-core.1`，Pages manifest 与在线 bundle SHA 校验通过。
- 2026-12-01：Model proxy 集中活动视图：新增 broker `GET /v1/model-proxy/audit?limit=100`、client `modelProxyAuditAll()` 与 PWA Model Access 最近活动表；仅汇总当前 model-proxy sandbox 的 metadata-only created/rotated/rotate-failed/credential-assigned 事件，不返回 token/key/body/prompt；real-Docker E2E 验证单 sandbox 与集中 audit 一致。已发布 companion `v0.7.51-companion.1` / core `v0.3.36-core.1`，Pages manifest、在线 bundle SHA 与 PWA 集中活动页面均已校验。
- 2026-12-01：修复 model-proxy sandbox 创建失败与 Agent recipe 交互：sidecar 镜像缺失时 broker 使用本地 base image（优先 `she-sandbox-node:24.04`，否则当前 sandbox 镜像）执行 `docker build --pull=false --network none` 自动构建，不再尝试从 Docker Hub 拉取 local-only tag；Agent recipe 创建表单允许选择 model-proxy 并展示 Base URL/预算字段，internal network 下要求勾选“镜像已预装 Agent”并跳过 npm bootstrap；Max requests 支持 0 = 不限制，默认提高到 1000 并说明只计算模型请求；已安装 Agent 后隐藏安装按钮。real-Docker 已验证删除 sidecar 镜像后自动构建并完成 E2E。发布 companion 0.7.52 / core 0.3.37。
- 2026-12-01：Model proxy provider Base URL 预设：Sandboxes 创建表单提供 OpenCode Zen / DeepSeek / 阿里云 DashScope / 智谱 GLM / Kimi / OpenAI 预设并保留手动输入；capability 默认 allowlist 与 sandbox sidecar endpoint 改为继承 upstream pathname，修复 `/compatible-mode/v1`、`/api/paas/v4` 等 provider 路径被丢弃的问题；新增 model-proxy 路径保留单测与 real-Docker E2E（providerPath=/compatible-mode/v1）。已发布 companion `v0.7.53-companion.1` / core `v0.3.38-core.1`，Pages manifest、在线 bundle SHA 与 PWA provider 预设均已校验。
- 2026-12-01：OpenCode Go 与上游请求头：PWA 增加 `https://opencode.ai/inference/go/openai/v1` 预设并自动生成稳定 `x-opencode-session`；capability 新增安全 `upstreamHeaders`（禁止 authorization/host/cookie/hop-by-hop），proxy 注入并覆盖同名 agent header，Model Access rebind 保留 headers；新增 header 注入/非法 header 单测与 real-Docker E2E。另修复 model-proxy stopped 后启动：token 文件缺失时自动 rotate capability 重建 token，sidecar/sandbox 启动失败回滚；PWA 对 unknown 状态也提供 Start。记录 Docker 镜像全局缓存复用。已发布 companion `v0.7.54-companion.1` / core `v0.3.39-core.1`，Pages manifest、在线 bundle SHA 与 PWA OpenCode Go/header 编辑器均已校验。
- 2026-12-01：全局规划建设：新增 `docs/GLOBAL-ROADMAP-2026-12.md`，按运行可靠性、Agent Runtime 平台化、模型访问与安全、可观测性、PWA 信息架构、跨平台交付六个工作流收敛后续路线；PWA Dashboard 新增 Operational readiness 聚合卡，覆盖 companion/control/broker/model proxy/credential/capability/sandbox/agent/task，并提供深链与 30 秒刷新；新增纯函数 readiness 测试与 M8 任务组。已发布 companion `v0.7.55-companion.1`，Pages manifest、在线 bundle SHA 与 PWA Operational readiness 均已校验。
- 2026-12-01：修复 model-proxy + preinstalled Agent 创建后 stopped 的根因可见性：新增 broker `POST /v1/images/agent-check`，用无网络/只读/cap-drop 临时容器执行 `command -v <binary>`；PWA 在 model-proxy recipe 创建前强制验证预装 Agent，失败直接阻止；SandboxView 增加容器 `lastError`。修复 Model Access 不能删除 API key：新增 `POST /v1/sandboxes/:name/model-proxy/detach`，支持停止 sandbox 解绑/重新签发 capability；删除 key 时仅允许自动解绑已停止 sandbox，running sandbox 会阻止删除。OpenCode Go preset 修正为 `/inference/go/openai/v1`。real-Docker E2E 覆盖 agent binary probe、detach/reattach 与 token 重建。已发布 companion `v0.7.56-companion.1` / core `v0.3.40-core.1`，Pages manifest、在线 bundle SHA 与 PWA agent-check/detach/lastError 均已校验。
- 2026-12-01：修复删除 sandbox 后 Agents 页面残留旧 agent：AgentRuntimeManager 在 broker 成功返回 sandbox 列表时清理对应 `sandbox:<name>:<kind>` registration，broker 暂时不可用则保留并降级展示；AgentRegistrationRepository 增加 delete（InMemory + SQLite）；Agents 页面每 30 秒静默刷新 registry。新增 stale/offline 回归测试与 SQLite delete 测试。发布 companion 0.7.57 / core 0.3.41。
- 2026-12-01：预装 Agent 镜像构建闭环：companion 新增 `agent-image-build` job，使用 recipe/version/base image 在 Docker build 中安装固定版本 Agent，输出 `she-agent-<kind>:<version>` 本地镜像；Sandboxes 创建表单新增构建按钮、日志与自动切换预装模式；broker agent-check 继续在创建前验证 binary。真实 Docker smoke 成功构建 `she-agent-opencode:e2e-test` 并确认 `opencode` 在 PATH。已发布 companion `v0.7.58-companion.1`，Pages manifest、在线 bundle SHA 与 PWA 预装 Agent 镜像构建入口均已校验。
- 2026-12-01：Sandbox 失败诊断增强：broker 新增 `GET /v1/sandboxes/:name/logs?tail=200`，client/PWA API 与 Sandbox 卡片“查看容器日志”面板；日志仅本机显示，不写入 event/artifact/audit；real-Docker E2E 验证容器启动日志读取。发布 companion 0.7.59 / core 0.3.42；Pages manifest、在线 bundle SHA 与 PWA 日志面板已验证。
- 2026-12-01：预装 Agent 镜像构建按钮扩展到 egress 模式；当 egress 容器内 npm bootstrap 受网络/registry 影响失败时，可先用同一按钮构建本地预装镜像，再以预装模式创建 sandbox。发布 companion 0.7.60。
- 2026-12-01：修复“勾选预装 Agent 后直接创建仍报 binary 缺失”：当 image 仍是 recipe base image 时，submit 流程自动调用 companion `agent-image-build` 构建本地预装镜像、更新 image 字段并重新执行 agent-check；UI 显示自动构建提示与流式日志。已发布 companion `v0.7.61-companion.1`，Pages manifest 与在线 bundle SHA 校验通过。
- 2026-12-01：Sandbox repair 诊断/修复 API：新增 `GET /v1/sandboxes/:name/diagnostics` 与 `POST /v1/sandboxes/:name/repair`，检查 container/image/home/network/sidecar/capability/token 漂移；可安全修复 stopped container/sidecar、缺失 token（rotate）和缺失 sidecar（本地重建），PWA 卡片新增诊断/修复面板。已发布 companion `v0.7.62-companion.1` / core `v0.3.43-core.1`，Pages manifest、在线 bundle SHA 与 PWA 诊断/修复面板均已校验。
- 2026-12-01：Agent 镜像构建可验证性：companion `agent-image-build` 在 build 成功后用无网络/只读临时容器执行 `command -v <binary>`，失败则 job 失败并输出明确日志；成功输出 image ID；Sandboxes 表单新增“检查当前镜像的 Agent”按钮。发布 companion 0.7.63。
- 2026-12-01：Egress → model-proxy 安全转换与 Agent 镜像可观测性：broker 新增 `POST /v1/sandboxes/:name/model-proxy/convert`，仅允许已停止的 egress sandbox，保留 home/cache/inbox/outbox/workspace，替换为 per-sandbox internal network + capability sidecar；可选 `expectedBinary` 在提交前验证保留 home/PATH 中的 Agent，失败时撤销 capability、恢复旧 descriptor 并尽力重建旧 egress 容器；新增 PWA 转换表单、client API、metadata-only convert audit。agent-image-build 增加 `she.agent.*` labels 与 `noCache` rebuild；broker agent-check 返回 image ID/版本/model-proxy compatibility，PWA 在受管镜像校验失败时自动无缓存重建并复检。修复创建表单未传递 `maxEstimatedCostUsd`。Vitest 65 files / 299 tests；real-Docker E2E 覆盖 home 中 Agent 保留、sidecar credential 注入与 convert audit。新增 `docs/SANDBOX-MODEL-PROXY-CONVERSION.md`。已发布 companion `v0.7.64-companion.1` / core `v0.3.44-core.1`；CI success，Pages success，在线 manifest 与 bundle SHA 已校验。
- 2026-12-01：Agent 镜像构建全链路审计与修复：定位并修复 companion/broker 使用 `sh -lc command -v` 时被 Debian/Node 镜像 `/etc/profile` 重置 PATH 导致的假阴性——此前镜像中实际有 `opencode` 仍被判失败；验证改为显式 `/home/agent/.local/bin` PATH + 可写 `/tmp` 并执行 recipe smoke command（如 `opencode --version`）。npm 安装增加 postinstall 特性检测与仅针对受审包的 `--allow-scripts`。抽出 `sandbox-agent-image-build.mjs` 统一 Dockerfile/安装脚本/验证命令，新增 `pnpm e2e:agent-images` real-Docker matrix；实测 opencode、dsh、pi、kimi、qwen、zcode 六类镜像构建、binary smoke 与 `she.agent.*` labels 均通过。模型代理新增 `OPENAI_*`/`DEEPSEEK_*` 非 secret placeholder 别名；broker 新增 Kimi `config.toml` 与 Pi `models.json` managed provider 写入，Qwen/OpenCode writer 继续保留。Hermes 明确标记为需要 GitHub/uv/upstream 网络或走 egress→model-proxy 转换；ZCode 明确为 bridge-only 且需要外部 runtime。Vitest 66 files / 306 tests。新增 `docs/AGENT-IMAGE-BUILD.md`。已发布 companion `v0.7.65-companion.1` / core `v0.3.45-core.1`。
- 2026-12-01：Unified Operational Health API：companion 新增 `GET /api/operational-health`，聚合 companion/control-plane/broker/model-proxy/credential/capability/sandbox/agent/task，并通过 `Promise.allSettled` 隔离单组件故障；每个 check 返回 `status/detail/remediation/target/route`，PWA Dashboard 优先使用统一报告并保留旧 companion 的本地 readiness fallback；新增纯聚合测试与 missing-socket companion integration test。Vitest 67 files / 309 tests。新增 `docs/OPERATIONAL-HEALTH.md`。已发布 companion `v0.7.66-companion.1`；core `0.3.45` 无变更；CI success，Pages success，在线 manifest 与 bundle SHA 已校验。
- 2026-12-01：修复预构建 Agent 镜像与 sandbox 持久 home 挂载冲突：旧 builder 将 Agent 安装到镜像内 `/home/agent/.local`，但 broker 创建 sandbox 时把持久 home bind mount 到 `/home/agent`，覆盖隐藏了镜像内 binary，导致 Node entrypoint 报 `Cannot find module '/opencode'`。builder 改为安装到 `/opt/she/agents/<id>/<version>` 并仅通过 `/usr/local/bin/<binary>` 暴露命令；构建后验证和 broker `agent-check` 都使用空 tmpfs 覆盖 `/home/agent` 模拟真实挂载。real-Docker 验证新镜像在空 home 挂载下 `opencode serve` 正常监听，旧 home-only 镜像被 agent-check 正确拒绝。更新 `docs/AGENT-IMAGE-BUILD.md`。已发布 companion `v0.7.67-companion.1` / core `v0.3.46-core.1`。
- 2026-12-01：Sandbox container recreate：新增 broker `POST /v1/sandboxes/:name/recreate`、client/PWA“用当前镜像重建容器”，用于 image tag 重建后旧容器 rootfs 不更新的场景。仅允许 stopped sandbox；创建临时 replacement container，套用真实 home/workspace mounts，可选 `expectedBinary` 预检，随后 rename 旧容器为 backup、替换稳定容器名、成功后删除 backup；失败时恢复旧容器。model-proxy capability/token、credential 分配与持久数据保持不变。新增 rename runtime primitive、fake-Docker 正常/回滚测试；real-Docker E2E 验证 capability/token 保留、audit 与重启。Vitest 67 files / 312 tests。新增 `docs/SANDBOX-CONTAINER-RECREATE.md`。已发布 companion `v0.7.68-companion.1` / core `v0.3.47-core.1`；CI success，Pages success，在线 manifest 与 bundle SHA 已校验。
- 2026-12-01：修复 model-proxy sandbox 的 Agent HTTP endpoint 不可达：Docker internal-only network 不发布端口且 rootless host 无法直连容器 internal IP，导致 sandbox running / agent starting / endpoint unavailable。model-proxy sidecar 升级 `0.2.0`，在 internal network 内把 `she-<sandbox>:<agent-port>` 通过 host UDS `<sandbox>/agent-runtime/agent.sock` 暴露给 control-plane；新增 `SandboxAgentRuntimeView.transport/socketPath`、OpenCode client fetch transport、sidecar UDS HTTP forwarder、Agent tunnel diagnostics/repair/recreate 逻辑。另修复 Agent disabled 语义：新增 `disabledByUser`，health 失败不再显示为“用户禁用”，PWA 启用/禁用按钮与诊断文案按真实原因区分。新增 bridge UDS test、control-plane Unix-socket runtime test、real-Docker model-proxy Agent `/api/info` tunnel 与 recreate token 保留验证。Vitest 67 files / 315 tests。新增 `docs/AGENT-HTTP-TUNNEL.md`。已发布 companion `v0.7.69-companion.1` / core `v0.3.48-core.1`；CI success，Pages success，在线 manifest 与 bundle SHA 已校验。
- 2026-12-01：完成 T8.3：预构建 Agent 镜像 identity pin（local image ID + 可选 repository digest）、`she.agent.id/version/binary/install-prefix` 标签校验、broker `/v1/images/agent-check` compatible/issues 结果、SandboxSpec.agentImage 创建/重建绑定、SandboxView.agentImage 版本视图、PWA 创建自动 pin 与重建显式 pin，以及 real-Docker image matrix identity assertions。
- 2026-12-01：完成 T5.1/T8.4：dsh headless model-proxy profile patch。broker 使用 YAML document 局部 merge `/home/agent/.dsh/profiles/headless/cordis.patch.yml`，只管理 `llm-pi-ai.providers.she-proxy` 和缺失的 `agent-default-model`，保留用户其他 provider、注释与未知插件；`preserved` fail-closed；dsh driver 诊断展示 profile patch 状态。真实 Docker 发现并修复主容器 `/tmp` 的 `noexec` 导致 dsh native-addon loader 失败的问题。新增 `pnpm e2e:dsh-model-proxy`，真实 dsh `0.2.2-rc.5` headless 经 sidecar 调用 fake OpenAI 上游，验证 host key 注入且 sandbox 无 provider key/capability token。Vitest 68 files / 323 tests。
- 2026-12-02：完成全局代码/功能/结构审核，报告见 `docs/CODE-AUDIT-2026-12-02.md`。修复 T8.13：为 Agent HTTP UDS、control-plane、broker 和 model-proxy host socket 增加 100-byte 安全预算、确定性短路径 fallback（`<shortRoot>/<sha256(sandboxRoot)[:20]>/agent.sock`）、`SHE_AGENT_SOCKET_DIR` override、destroy 清理与 fail-closed 错误；真实 rootless Docker 使用 >100-byte dataRoot 验证 `/api/info` UDS 仍可用。修复 T8.14：model-proxy path prefix 改为路径边界匹配，阻止 `/v1` prefix 匹配 `/v1evil`。新增/更新 socket、config、proxy 单测与 E2E。
- 2026-12-02：修复真实 Chat/Task `invalid or expired proxy capability`。根因是 model-proxy capability 默认 TTL 仅 1 小时且过期后不会自动恢复。T8.15：默认 TTL 提升到 30 天；capability rotate 同时续期；broker 在 start/restart/health/repair、control-plane 在 sandbox agent resolve 时检查 expiry，进入续期窗口或已过期时通过 admin API reissue、原子替换 sidecar-only token、撤销旧 capability、更新 registry/audit；`SandboxView.modelProxy.expiresAt` 与 PWA 卡片显示到期时间；真实 Docker E2E 通过 revocation 模拟过期并验证健康检查自动 reissue。Vitest 69 files / 331 tests。
- 2026-12-02：完成 T6.17/T6.18/T6.19。Chat 改为 Topic 内多 AgentSession 模型：顶部列出同 Topic 不同 Agent 的 session 并以稳定色相区分，点击 session 加载独立 transcript，未读事件只标记不混入当前消息；Topic 页面 session 卡片可直接“进入会话”。新增 durable `task.user_message` 事件与 `GET /v1/sessions/:id/messages` transcript 投影；OpenCode adapter 增加 real-time form 轮询、`interaction-request` 事件和 `POST /v1/sessions/:id/interactions/:id/reply` 回复链路；修复复用 session 时 stale outcome 导致提前 turn-end 的竞态。Tasks/Events 合并为 History 双 tab，保留 #/tasks/:id 与 #/events 深链。新增 `docs/CHAT-TOPIC-SESSIONS.md`。
- 2026-12-02：完成 T6.20。Chat transcript 增加 `historyClearedAt` 投影边界：`DELETE /v1/sessions/:id/messages` 与 `DELETE /v1/topics/:id/messages` 只清空 Chat 展示，不删除 Task/Event/Artifact 审计历史；Chat/Topics 增加二次确认清空按钮。Chat 消息窗口默认滚动到最新，用户上拉后停止自动跟随并显示“跳到最新消息”。新增 Topic/Session management service、transcript filtering、route/client 测试。
- 2026-12-02：修复 Core `0.3.53`/`0.3.54` 无法从 `0.3.49` 升级的启动失败。根因是 dsh YAML 合并引入的 CJS `yaml` 包被 esbuild 打进 ESM bundle 后触发 `Dynamic require of "process" is not supported`，broker 启动即退出，companion health check 超时并回滚。Core bundle 构建增加 `createRequire` ESM banner，并新增 `scripts/smoke-core-bundle.mjs`：`build:core` 现在会实际启动 control-plane+broker，校验两个 UDS health 与版本。已实测 `0.3.49` 数据目录升级到 `0.3.55` 后 health 正常。
- 2026-12-09：确认 M9 真正 Flat Team / 动态 Agent 管理规划；开始 Slice 0/1。已落地 protocol `ConversationRouteView`/`PutConversationRouteRequest`、core `ConversationRoute` repository、SQLite v20 migration + integrity checks、in-memory repository、ConversationRouteService、`/v1/conversations/:key/route` API，以及 Gateway 普通消息优先使用 active route 并在提交后持久化 route/session。新增 route service/server/store 定向测试；下一步补 PWA 切换、Gateway `/agent`、Connector→Group 默认路由迁移与命令路径。
- 2026-12-09：完成 M9 Slice 1 后端主路径。Gateway 普通消息会按 `ConversationRoute` 选择 active Agent/session，并在 TaskSubmission 后回写 route；新增 `/agent <id>` 与 `/agent new <id>`，后者创建新 AgentSession 并写回 route。`@she/client` 增加 conversationRoute/putConversationRoute，CLI 增加 `conversation route` 读取与 `conversation route set`。修复 `requestJson` 不支持 PUT。定向 server/command/store/route service 测试通过，全量 Vitest 103 files / 521 tests 通过，tsc 与 PWA vue-tsc 通过。下一步：Group owner 权限映射、Connector→Group/defaultAgentId、PWA route UI，再进入 Slice 2。
- 2026-12-09：完成 M9 Slice 0/1。Connector 新增 `groupId` / `defaultAgentId` / `ownerActorId`，旧 `agentId` 作为 default alias；control-plane 校验 Group enabled、默认 Agent 是 enabled 成员，并移除 Connector 默认 Agent 的全局 Secretary 角色要求。`/agent` 命令增加 ownerActorId 越权拒绝；`/submit` 成功后会回写 ConversationRoute。PWA Gateway 改为 Group + 默认 Agent 表单（不再锁死 Agent），PWA Chat 继续使用现有 Agent/Session 选择器。新增 `docs/CONVERSATION-ROUTING.md`，更新 `docs/GATEWAY.md`。全量 Vitest 103 files / 521 tests、tsc、PWA vue-tsc 通过。下一步进入 Slice 2：TeamLeadGrant / 动态 coordinator。
- 2026-12-09：完成 M9 Slice 2 主路径。新增 SQLite v21：Task `root_task_id`/`coordinator_agent_id`、`team_lead_grants`；新增 TeamLeadGrant repository/service/API；TaskService 自动建立根任务 coordinator 并让子任务继承 root/coordinator；TeamToolService 改为按 task coordinator + active TeamLeadGrant 授权，不再读取全局 agentRole；WorkerGroupRouter、AgentGroupService 移除全局 Secretary/Worker 角色限制；Federation 双方协调者改由 active TeamLeadGrant 解析；PWA Teams 改为 Coordinator/Member 动态标签并支持设置/撤销 Team Coordinator。新增 `docs/FLAT-TEAM-DYNAMIC-COORDINATOR.md`。全量 Vitest 104 files / 526 tests、tsc、PWA vue-tsc 通过。下一步进入 Slice 3：Agent Work Queue 与 CPU 默认并发。
- 2026-12-09：完成 M9 Slice 3 主路径。新增 AgentWorkScheduler：按 Agent `concurrencyLimit`/`SHE_AGENT_DEFAULT_CONCURRENCY`/CPU 默认限制并发，TopicQueue 在 claim 前 reservation，容量不足任务保持 queued；TaskRunner 在 finally 释放 slot；AgentTurnCoordinator 支持可配置并发并与 task/inbox delivery 共享限流。AgentInstanceView/UpdateAgentRegistrationRequest 增加 concurrencyLimit；新增 `/v1/agents/:id/work`、`/v1/agents/:id/tasks`、`agent.work.*` 事件、client API 和 PWA Agents workload/concurrency 控件。新增 `docs/AGENT-WORK-QUEUE.md`。全量 Vitest 105 files / 531 tests、tsc、PWA vue-tsc 通过。下一步进入 Slice 4：统一模型目录/默认模型/session override 与 Gateway 命令权限。
- 2026-12-09：完成 M9 Slice 4 主路径。新增 ModelControlService 与统一 API：GET/PATCH Agent models、Session model override、AgentGroup 批量模型目录/设置；CLI 增加 `agent models` 与 `session model`，`agent model` 改走统一 API；Gateway `/model agent <agent-id> [provider/model]` 支持 Group Agent 模型列表/设置，并校验 ownerActorId、Connector Group 和成员资格；PWA Agents/Chat 改走统一模型 API，Teams 增加逐 Agent 模型设置与批量应用及部分失败提示。新增 `docs/UNIFIED-MODEL-CONTROL.md`。全量 Vitest 106 files / 535 tests、tsc、PWA vue-tsc 通过。下一步进入 Slice 5：迁移、文档收口与 dynamic route/lead/queue/model E2E。
- 2026-12-09：完成 M9 Slice 5 兼容收口主路径。新增 legacy TeamGroup Secretary → initial TeamLeadGrant 启动迁移、旧 Task coordinator fallback、Connector/ConversationRoute 兼容说明；新增 `docs/FLAT-TEAM-COMPATIBILITY.md` 并给旧 Flat Team 设计文档增加 superseded 注记。服务层、server/client、PWA 类型测试与 SQLite v21 迁移均通过；真实飞书/钉钉、真实 Docker 多 Agent 切换和跨进程 work lease 仍标记为后续真机验收。全量 Vitest 107 files / 538 tests、tsc、PWA vue-tsc 通过。
- 2026-12-09：补强 M9 Slice 3 跨进程并发。TaskRepository 新增 `countActiveByAgent`，TopicQueue 在 claim 事务内按 Agent 有效并发上限检查 dispatching/submitted/running 任务数，避免多 control-plane 共享 SQLite 时突破单 Agent 并发；新增跨 Topic 同 Agent 并发阻塞测试。AgentWorkScheduler 继续负责进程内事件/work view/AgentTurnCoordinator 限流。全量 Vitest 107 files / 539 tests、tsc、PWA vue-tsc 通过。
- 2026-12-09：M9 分支完成一次非发布 core bundle 构建 smoke：输出到 `/tmp/she-flat-team-core-bundle`，control-plane/broker 均启动健康检查通过，tar.gz SHA-256 `2494be5697098e7b7cc006c54e3a91804aa7d448103bcc3170c0b5d2f29ec312`。未写入 artifacts、未发布。
- 2026-12-09：将 Qwen Code 0 接入 PWA：Companion recipe 新增 `qwen-code-0`（opencode/dsh/dsh-web 之后），绑定 `she-qwen-code0-worker:0.1.0`、runtime kind `qwen-code-0`、HTTP port 4102、`/v1/health`、`she-qwen-code0-start`，并补齐 runtime-worker 镜像构建、sidecar/launcher 打包、`she.agent.*` 标签与 PWA 预装模式。修复 `qwen-code-0` 未复用 Qwen model-proxy config writer 以及 egress-proxy 未按 managed host-credential 分类的问题。真实 Docker E2E：Qwen Code 0 prompt、Team MCP、cancel、sidecar restart/resume 全部通过；Vitest 102 files / 515 tests。发布 companion `0.8.13-dev.1` / core `0.4.10-dev.1`。
- 2026-12-09：修复 Qwen Code 0 sandbox 在 rootless Docker 下 `Qwen Code 0 sidecar is unavailable: fetch failed`。根因是 runtime-worker 镜像使用 UID 1000 `agent`，而 broker 持久 home bind mount 在 rootless 容器内显示为 root-owned，Qwen daemon 无法读取 `/home/agent/.qwen/settings.json`，启动脚本等待健康超时后退出。worker 镜像改为与通用预装镜像一致的容器内 root（仍保留 read-only rootfs、cap-drop、no-new-privileges），并新增 Dockerfile 回归断言。真实 Docker 验证空/宿主 home 挂载下 sidecar `/v1/health` 可达。发布 companion `0.8.13-dev.2` / core `0.4.10-dev.2`。

- 2026-12-16：完成第一阶段 AgentRole 收敛与 Team 协调权限统一：新增 `AgentGroup.coordinatorAgentId`（SQLite v25）、Team Coordinator 显式切换/清除/自动首任与活跃委派任务阻断；统一 `CoordinationService` / `TeamToolService` / Federation / backup / Gateway 命令视图的 Coordinator 解析；Task 级 coordinator 不再作为授权来源；执行 LeadGrant permission/depth/fanout；Worker prompt context 最小化；PWA 移除 Sandbox `agentRole` 表单并改用 Coordinator API。新增任务单 `docs/20261216-任务-AgentRole收敛与Team协调权限统一.md`。`pnpm typecheck`、`pnpm test`（182 files / 897 tests）、`pnpm pwa:build` 通过。审核 4.1 P0 等执行链路/安全项与审批流仍待后续阶段。

- 2026-12-16：整理服务器安装文档，新增 `docs/SERVER-LAN-DEPLOYMENT.md`（专用普通用户、Node.js、rootless Docker、systemd 常驻、SSH 隧道打开 PWA 与排查），并在 `README.md`、`docs/DOCKER-INSTALL.md` 增加入口。
- 2026-12-16：完成 Coordinator 切换刷新与协作会话轮换：`AgentGroup.coordinatorEpoch`（SQLite v26）、切换前检查活跃任务/turn/busy session、旧 Team 协作会话 stale 标记与任务/mailbox 懒轮换、`team_send_message recipient.kind=coordinator`、旧线程回复 fail-closed、新 prompt 注入当前 Coordinator；新增任务单 `docs/20261216-任务-Coordinator切换与会话轮换.md`。`pnpm typecheck`、`pnpm test`（183 files / 907 tests）、`pnpm pwa:build` 通过。

- 2026-12-17：Kimi Code / MCode ACP sidecar 接入与 ACP 运行时模块化：新增 `@she/agent-kimi` / `@she/agent-mcode`、共享 `AcpSessionBackend` / `AcpRuntimeSidecar` / `SessionTeamMcpHost` / `SidecarSandboxDriver` + registry、`runtime-worker-registry.mjs`、broker model-proxy writers 拆分与多路由；Kimi worker 默认 `kimi-acp-no-subagent`（官方 `config.toml [tools] disabled=["Agent","AgentSwarm"]`），MCode 保持官方 standard（`features.delegation:false` 探针通过，`mcode-acp-no-subagent` recipe 待接入）；修复 SH-1~SH-4/KM-1/KM-7 等缺陷。真实 Docker E2E：Kimi/MCode/Qwen/dsh 全矩阵通过（含 Team MCP、并发、cancel、restart-resume 与 dsh modes）。Vitest 195 files / 975 tests。发布 companion `0.8.31-dev.1` / core `0.4.28-dev.1`。
- 2026-12-17：Kimi/MCode ACP 收口：新增共享 `@she/agent-config`（安全配置 IO + Kimi `[tools]`/MCode `delegation` 合并，adapter 与 broker 不再重复实现）；新增锁版本 `mcode-acp-no-subagent` recipe、`she-mcode-acp-no-subagent-worker:0.1.0` 镜像、`she-mcode-no-subagent-sidecar-start` 与 registry/builder/E2E tool schema 断言；Kimi/MCode/Qwen ACP sidecar 包装改为直接复用共享 `AcpRuntimeSidecar`。实测 Qwen 0.29.5 `qwen --acp` stdio ACP `session/close` 返回 `-32601`，保持 `closeOnDispose/closeCatalogSession=false` 并加回归测试。真实 Docker E2E：Kimi/MCode standard/MCode no-subagent/Qwen/dsh 全矩阵通过；同步定位 Qwen ACP session/new 后异步 MCP discovery 竞态并修正 E2E probe 作用域与 post-restart warmup，Qwen 连续 5 次重复通过。Vitest 197 files / 984 tests。
- 2026-12-17：完成 Kimi/MCode ACP 收口并发布 companion `0.8.32-dev.1` / core `0.4.29-dev.1`：MCode `mcode-acp-no-subagent` recipe/镜像/launcher、共享 `@she/agent-config`、Qwen `session/close` 实测（stdio ACP -32601，保持关闭）与 E2E 稳定性修复；Vitest 197 files / 985 tests，真实 Docker E2E 全矩阵通过；GitHub Release `dev` assets 与 Pages dev 通道已更新并在线校验 SHA-256/bytes。
- 2026-12-17：完成 Team 托管 Sandbox Agent 与 Coordinator 加固并发布 companion `0.8.33-dev.1` / core `0.4.30-dev.1`：Teams 页新增受控 Sandbox Agent 快捷创建面板与控制面 `POST /v1/agent-groups/:groupId/agents` 编排（健康等待 + 成员加入 + 可选 Coordinator + 失败回滚）；首个 Coordinator-capable Agent 默认成为 active Coordinator，无 Coordinator 时 UI 明确阻塞提示；新增单 TeamGroup 归属约束、`TeamMutationLock` 串行化切换/委派、显式默认 `TeamLeadGrant`、Coordinator create/revoke 路径统一与 legacy 能力回退 fail-closed；Sandboxes 删除 team-managed sandbox 自动清理成员关系；Agents/Sandboxes 显示 Team 归属。Vitest 200 files / 1000 tests，typecheck/notices/security/version consistency/PWA build 通过。
- 2026-12-17：完成 UI 文案澄清（Kimi/MCode recipe 从“无委派 worker”改为 `no-subagent`，Team 能力改为 Team worker / Team coordinator-capable）并落地 Claude Code ACP 适配：新增 `@she/agent-claude-code`、`ClaudeCodeSandboxDriver`、`claude-code-acp` recipe / worker image / launcher、Anthropic Messages model-proxy writer 与 GLM Anthropic endpoint preset；确认 GLM Coding Plan 官方支持 Claude Code，并完成真实 Docker mock-Anthropic E2E（prompt / ToolSearch Team MCP / cancel / restart-resume / 并发）。Vitest 202 files / 1008 tests；真实 GLM 账号与多路由全链路待后续验收。
- 2026-12-17：完成 Agent displayName / Agent ID 展示收口、Claude Code ACP 接入并发布 companion `0.8.34-dev.1` / core `0.4.31-dev.1`：不新增 slug/handle，PWA 选择器统一 `displayName (agentId)`；新增 `@she/agent-claude-code`、`claude-code-acp` recipe/worker image/driver、Anthropic Messages model-proxy writer 与 GLM preset；真实 Docker E2E 全矩阵含 Claude Code 通过；Vitest 203 files / 1010 tests；release assets 与 Pages dev 已更新并校验 digest。真实 GLM 账号与 model-proxy 多路由全链路仍待验收。
- 2026-12-18：新增 OpenAI Codex ACP sidecar/bridge 接入：新增 `@she/agent-codex`（`CodexAcpBackend` / `CodexRuntimeSidecar` / `CODEX_ACP_PROFILE`，长驻 `@agentclientprotocol/codex-acp@2.16.1` 桥接 Codex App Server）、control-plane `CodexSandboxDriver`（kind `codex`、sidecar 端口 4107、host-mediated Team MCP 能力）、companion `codex-acp` runtime-worker recipe / `she-codex-acp-worker:0.1.0` 镜像与 `she-codex-sidecar-start` launcher、broker `configureCodex` 单路由 `~/.codex/config.toml`（`model_providers.she-proxy`、`wire_api="responses"`、`env_key="SHE_MODEL_PROXY_API_KEY"`）writer、PWA Team recipe 入口与 runtime assets/e2e mock 支持；不改动 Kimi/MCode/Claude 等既有 recipe 行为。
- 2026-12-18：强化 Claude Code / Codex 模型列表与 SHE 切换：Claude `~/.claude/settings.json` 写入 `model` + `availableModels`（全部 allowedModels），归一化 `ANTHROPIC_BASE_URL` 末尾 `/v1` 并清理旧 `ANTHROPIC_MODEL`/`ANTHROPIC_DEFAULT_*_MODEL`，Claude profile 过滤 synthetic `default`；Codex 写入 `model_catalog_json`、`review_model` 与 `model_catalog_json` 文件（官方 base instructions + route 名称/effort），Codex/Claude sidecar `/v1/models` 返回真实 Route 模型并支持 `session/set_config_option(model)` 切换。单测、真实 writer+真实 adapter+sidecar 探针、真实 Docker E2E（含 model list/switch）全部通过；其它 harness 行为未改。
- 2026-12-18：完成 Codex ACP 接入与 Claude Code/Codex 模型目录/SHE 切换增强并发布 companion `0.8.35-dev.1` / core `0.4.32-dev.1`：Claude `model`+`availableModels`、base URL 归一化与 profile 过滤 `default`；Codex `model_catalog_json`+官方 base instructions+`review_model`；真实 Docker E2E 全矩阵 9 runtime 通过（Claude/Codex 含 model list+switch）；`pnpm build/typecheck/test`（205 files / 1023 tests）、notices/security/build-dev-release 通过；GitHub Release `dev` assets、Pages dev manifests、CI/Platform Smoke 均成功并完成在线 SHA-256 复核。
- 2026-12-18：修复 Sandboxes 创建 Sandbox Agent 报 `missing local action header`：PWA `createSandbox`/`pullSandboxImage`/`execSandbox` 与 `startJob` 统一改用 `localActionHeaders()`，补齐 `x-she-local-action` 与 pairing token；检查 Claude Code ACP 创建、镜像构建、校验、exec 与 Team 快捷创建路径，未发现其它独立请求头遗漏；新增行为回归测试与 PWA mutation fetch 静态检查。Vitest 206 files / 1026 tests；发布 companion `0.8.36-dev.1` / core `0.4.33-dev.1`，GitHub Release `dev` assets、Pages dev manifests、CI/Platform Smoke 均成功并完成在线 SHA-256 复核。
- 2026-12-18：完成 Model Access 路由协议/认证建模与 Claude Code / Codex 接入边界加固并发布 companion `0.8.37-dev.1` / core `0.4.34-dev.1`：Provider Route/capability 新增 optional `apiProtocols`（`openai-chat` / `openai-responses` / `anthropic-messages`）与 `authMode`（`bearer` / `x-api-key`），全链路透传并校验非法值；宿主 model-proxy 支持 `x-api-key` 注入并移除 sandbox 同名占位头；集中 recipe 约束（Claude Code 需 Anthropic Messages 且单 Route、Codex 需 OpenAI Responses 且单 Route、其他 OpenAI-compatible harness 用 `openai-chat`），PWA/Team/Broker/writer 双侧拦截显式不兼容；模型刷新按协议请求 `/models` 或 `/v1/models` 并解析 `display_name`；Model Access 新增 Anthropic 官方预设与协议/认证选择。Vitest 206 files / 1038 tests、typecheck/notices/security/PWA build、`pnpm e2e:model-proxy`、build-dev-release 通过；GitHub Release `dev` assets、Pages dev manifests、CI/Platform Smoke 均成功并完成在线 SHA-256/digest 复核；真实 Docker 9-runtime 全矩阵需在具备 qoder 镜像与各 runtime/provider auth 的环境复验。
- 2026-12-18：完成 Model Access 接口类型优先交互优化并发布 companion `0.8.38-dev.1` / core `0.4.35-dev.1`：PWA 新增 API Key 与已有 Route 编辑面板将接口类型前置到 Base URL 之前，按 OpenAI-compatible / OpenAI Responses / Anthropic Messages 过滤 Base URL 预设并联动默认协议与认证方式；Provider 保持自由文本并在 Base URL 为空时自动匹配预设；打开历史无 `apiProtocols` / `authMode` 的 Route 时从匹配预设补齐缺失元数据且不覆盖显式值；新增与 companion 一致的 `/models` 与 `/v1/models` 刷新提示，更新 Sandboxes egress-proxy 认证头文案。新增 `apps/pwa/tests/model-proxy-presets.spec.ts`（12 tests），Vitest 207 files / 1050 tests、build/typecheck/PWA build/notices/security/e2e:model-proxy/build-dev-release 通过；GitHub Release `dev` assets、Pages dev manifests 已更新并完成线上 SHA-256/content-length 与 release digest 复核。未新增未经验证的 OpenCode Anthropic 预设。
- 2026-12-19：完成 Model Access Base URL 提示/自定义预设与 Sandbox 镜像源默认值优化并发布 companion `0.8.39-dev.1` / core `0.4.36-dev.1`：Base URL placeholder 按接口类型联动，补 OpenCode Go 的 OpenAI Chat/Responses/Anthropic 预设，支持手动保存浏览器本地自定义预设与 `×` 删除，明确 Credential ID 唯一主键与 Provider 可重复标签并在 PWA 拒绝重复 ID；Sandbox 镜像源改为 DaoCloud→1ms→1Panel→官方源并将默认值改为 `daocloud`。Vitest 207 files / 1054 tests、typecheck/PWA build/notices/security（1251 tracked files）/e2e:model-proxy/release:check-versions/build-dev-release 通过；Release hygiene 1262 files 通过并完成去敏发布；GitHub Release `dev` 10 个资产与 Pages dev 通道已更新，CI/Platform Smoke/Pages 均 success 并完成线上 SHA-256 与 Release 下载产物复核。
- 2026-12-19：完成安全审计修复、Model Proxy IPv4-mapped IPv6 SSRF 加固与 PWA 结构/按键/帮助/可读性优化并发布 companion `0.8.40-dev.1` / core `0.4.37-dev.1`：Core 更新 manifest/bundle URL 白名单与 trusted 来源约束，companion/launcher 发布资产校验，安装脚本 VERSION 校验与安全 state.json 写入；Model Proxy IPv6 hextet 解析拦截 `::ffff:127.0.0.1`/`::ffff:169.254.169.254`/fc00::/7/fe80::/10/ff00::/8；Secret 轮换保留 Provider Route 元数据与 label；PWA 配对令牌 fragment 形式；修复 TasksPage SFC style 嵌套、Chat Cmd+Enter、Model Access 删除/计数/刷新、Sandboxes 重复按钮与错误文案、Schedule/Help/全局 CSS 行显示与帮助说明。Vitest 207 files / 1059 tests、typecheck/PWA build/launcher build/notices/security（1252 tracked files）/e2e:model-proxy/release versions/build-dev-release 通过；Release hygiene 1391 files 通过并完成去敏发布；GitHub Release `dev` 10 个资产与 Pages dev 通道已更新，CI/Platform Smoke/Pages 均 success 并完成线上 SHA-256 与 Release 下载产物复核。
- 2026-12-20：新增千问AI平台 Anthropic Messages 预设并修复 Sandbox 名称自动刷新并发布 companion `0.8.41-dev.1` / core `0.4.38-dev.1`：Model Access 新增 `qianwen-anthropic` 预设（`https://maas.qianwenaiapi.com/apps/anthropic`，`anthropic-messages`，`x-api-key`）及 `qianwen`/`qianwen-ai`/`qianwenai`/`qianwenaiapi`/`qianwen-anthropic` Provider 自动匹配，补充 `/apps/anthropic` 不提供 `/v1/models`、需手动添加模型 ID 的提示；Sandbox 创建成功后自动生成新的 `sbx-xxxxxxxx` 名称，打开表单或刷新列表发现草稿名冲突时也会重新生成，新增 `createSandboxName()` 与回归测试。Vitest 207 files / 1062 tests、typecheck/PWA build/notices/security（1253 tracked files）/release versions/build-dev-release 通过；Release hygiene 1401 files 通过并完成去敏发布；GitHub Release `dev` 10 个资产与 Pages dev 通道已更新，CI/Platform Smoke/Pages 均 success 并完成线上 SHA-256 与 Release 下载产物复核。
- 2026-12-20：完成 Gateway 交互式模型选择、分层帮助、owner `/update` 更新命令与 sandbox-first 默认路径并发布 companion `0.8.42-dev.1` / core `0.4.39-dev.1`：飞书 `/model select` 两阶段表单、`/model` 直接语法与卡片按钮、`/help` 分类展开、`/update [status|core|app] [stable|dev]`、worker 默认开启、宿主 OpenCode 降级为可选 legacy、任务提交移除 host fallback；同时修复 `she-update` 请求组件 manifest 检查 fail-closed。Vitest 208 files / 1067 tests、typecheck/PWA build/launcher build/notices/security（1255 tracked files）/release versions/build-dev-release 通过；发布后复核 GitHub Release `dev` asset digest 与 Pages dev 在线 manifests SHA-256 一致。
- 2026-12-20：完成 `0.8.42-dev.1` 代码审核修复并发布 companion `0.8.42-dev.2` / core `0.4.39-dev.2`：收紧 `/update` 外部 Connector 权限（缺少 owner access 不再落入本机路径）并在更新桥二次校验 owner；`/v1/commands`、`/v1/interactions` 增加 envelope 校验，畸形/空 actor 请求返回 `protocol_mismatch`；`/model` 卡片按钮同时携带 `interactionId` 与 `value` token；修复 `/api/updates/status` 最近 job detail 取最后一个可读事件、worker 禁用文案和 `/status` 文档歧义。Vitest 208 files / 1068 tests、typecheck/notices/security（1256 tracked files）/release versions/build-dev-release（core smoke + 1390 files hygiene）通过；CI run `50585439633`、Platform Smoke `50585439628`、Pages `50585439682` 均 success；GitHub Release `dev` 资产 digest 与 Pages dev 在线 manifest/bundle SHA-256 已复核一致。
- 2026-12-21：记录“Worker→Coordinator 消息后 connect Coordinator 再发消息报 `session already has an active prompt`”问题：确认 runtime 单 session 单 active prompt 保护正常，根因是 TaskRunner 与 CommunicationDeliveryWorker 仅按 agentId 并发限流（默认 CPU 核数），同一 AgentSession 的 task/mailbox turn 可重叠；当前可通过等待前一个 turn 结束并重发、改用新 session 或临时并发=1 规避；修复列为待开发（MX3.3），详见 `docs/20261221-待开发-同Session并发Prompt冲突.md`。
- 2026-12-21：完成 Agent→用户文件出站首版：新增 host tool `task_publish_artifact`、broker `POST /v1/sandboxes/:name/outbox-exports`、`TaskArtifactService`（outbox→durable artifact）、`artifact.created` 的 `sha256/mediaType` 透出，以及 connector-scoped artifact list/download 授权；保留 `team_send_file` 作为 Agent↔Agent 交接，User→Worker→Coordinator→User 频道回写仍为后续项。新增 `docs/20261221-实现-Agent用户文件出站.md`。
- 2026-12-22：完成 Team 共享工作区主路径：broker 新增 managed shared resources（`/shared/<resourceId>`、一写多读、owner rw 约束、realpath/symlink 防逃逸、文件上传与 outbox publish）、`SandboxSpec.sharedMounts` 与 `SandboxRecreateRequest.sharedMounts`；control-plane 新增 `/v1/shared-workspaces` CRUD/binding/upload API，运行中 sandbox 默认拒绝，`rebind=true` 时经 active turn/session/task 空闲守卫后执行 stop→recreate→start；Team 新增 `team_shared_workspace`（Coordinator list/grant/revoke），`team_delegate_task`/`team_send_message` 支持 `sharedWorkspaces` 引用校验与自动路径注入，`team_send_file` 支持 `sharedWorkspaceId` publish-first；共享资源支持 `expiresAt` TTL，broker 定时清理未挂载过期资源；PWA Workspaces 页面增加共享工作区管理面板；`pnpm typecheck`、`pnpm test`（222 files / 1233 tests）、`pnpm pwa:build` 通过。
- 2026-12-22：完成 Team 共享工作区并对齐发布 companion `0.8.59-dev.1` / core `0.4.56-dev.1`：broker 新增 `/shared/<resourceId>` managed shared resources、`SandboxSpec.sharedMounts` / `recreate` 挂载切换、单 writer/owner 约束、文件上传、outbox publish 与 `expiresAt` TTL 清理；control-plane 新增 `/v1/shared-workspaces` API、空闲守卫的 stop→recreate→start 安全重绑与上传；Team 新增 `team_shared_workspace`（同 Team list/grant/revoke）、`sharedWorkspaces` 消息/任务引用、`team_send_file` publish-first（只读发送方拒绝、ownerless 跨 Team 资源隐藏）；PWA Workspaces 页面新增共享工作区管理面板；审核修复后 `pnpm typecheck`、`pnpm test`（222 files / 1234 tests）、`pnpm pwa:build`、notices/security/release versions、dev release build/hygiene 通过；GitHub Release `dev`、Pages dev manifests/bundles 在线 SHA-256 复核一致，CI / Platform Smoke / Pages workflow 通过。
- 2026-12-22：完成 Kimi Code Bash 审批归一化与 ACP ToolCallUpdate 合并并发布 companion `0.8.60-dev.1` / core `0.4.57-dev.1`：共享 ACP backend 按 `toolCallId` 合并 `session/update` 与权限请求中的部分 tool call 字段；Kimi 展示 `content` 命令恢复为 shell command，未知命令为 medium、危险命令继续 high/critical；修正 Codex MCP/shell 判定顺序、请求级 `_meta.is_mcp_tool_approval`、关联 MCP server/tool 透传与 `DENIED_TOOLS` 误伤 shell 问题；Qwen 不再信任模型可控 `rawInput.name` 并同步修正 MCP/shell 顺序、请求级 `_meta` 与 content 回退；`pnpm typecheck`、`pnpm test`（222 files / 1246 tests）、notices/security/release versions、dev release build/hygiene 通过；GitHub Release `dev`、Pages dev manifests/bundles 在线 SHA-256 复核一致，CI / Platform Smoke / Pages workflow 通过。
- 2026-12-25：发布 SHE public packages `v0.1.6-packages.1`（`@she/protocol 0.1.4`、`@she/client 0.1.6`、`@she/gateway-sdk 0.1.4`，含 Task Origin、canonical 终态信封、共享工作区/拓扑与 Sandbox 事务契约）并发布 dev 通道 companion `0.8.64-dev.1` / core `0.4.61-dev.1`：包含 SQLite v41 不可变 Task Origin、任务身份/终态信封、取消与运行态恢复/toolCallId 遥测、Team 等待、DSH/overlay 与 worker image revision、Sandbox 事务 apply-settings/网络模式族迁移/policy-only detach/shared resource、Model Proxy 无限配额与 429 区分、共享拓扑投影/草稿 Save & Apply/图谱、ETag 304、Events 虚拟滚动/分页竞态修复，以及 feishu4dsh connector allowlist 新增并默认固定 0.30.0；`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（248 files / 1500 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core smoke、companion verify 与 release hygiene（1557 files）通过；GitHub Release `v0.1.6-packages.1` 与 `dev` 资产 digest、Pages `/dev` 在线 manifests/bundles/launcher 及 `/connectors/0.30.0/` 镜像 SHA-256 复核一致；CI run `51701969765`、Pages run `51701969663`、Platform Smoke run `51701969661` 均 success；发布前完成去敏审计。
- 2026-12-25：发布 dev 通道 companion `0.8.65-dev.1` / core `0.4.62-dev.1`：feishu4dsh connector allowlist 新增并默认固定 `0.30.1`（connector + `@she/client 0.1.6` + `@she/protocol 0.1.4` immutable SHA-256），每个 pinned release 绑定自身 `sheClientVersion` / `sheProtocolVersion`，companion 安装快路径与安装后校验按请求 release 执行，避免旧 pinned 版本被最新包版本误判；PWA mock 与 connector release 测试同步更新；`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（248 files / 1502 tests）、`pnpm pwa:build`、`bundle smoke`、`companion verify`、connector staging 与 release hygiene（1562 files）通过；GitHub Release `dev` 10 个新资产 digest、Pages `/dev` manifests/bundles/launcher 与 `/connectors/0.30.1/` 镜像 SHA-256 在线复核一致；CI run `51711005428`、Pages run `51711005412`、Platform Smoke run `51711005450` 均 success；发布前完成去敏审计。
- 2026-12-25：修复共享工作区 policy-only detach 的控制面 broker receiver 丢失（无 receiver 调用导致 `Cannot read properties of undefined (reading 'requestJson')`，请求未到 broker）并发布 dev 通道 companion `0.8.66-dev.1` / core `0.4.63-dev.1`：`detachSharedMountsPolicyOnly` 显式 `.bind(this.deps.broker)`，停止后的 sandbox 可正常策略解除旧共享挂载、删除旧容器并标记 `pendingRecreate`，随后删除旧共享资源而无需删除 sandbox；新增依赖 `this` 的 regression test（修复前可复现同一报错）；`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（248 files / 1503 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core smoke、companion verify、runtime image manifest、release hygiene（1563 files）通过；GitHub Release `dev` 资产 digest、Pages `/dev` 在线 manifests/bundles/launcher 与 Release fallback SHA-256/bytes 复核一致；CI run `51721840391`、Pages run `51721840540`、Platform Smoke run `51721840531` 均 success；发布前完成去敏审计。
- 2026-12-25：完成安全审核整改并发布 dev 通道 companion `0.8.67-dev.1` / core `0.4.64-dev.1`：宿主机挂载保护补齐受保护路径祖先双向检查并同步 Companion 迁移预检；附件存储新增全局/per-connector 累计配额、并发串行预留、TTL 引用保留/刷新、崩溃孤儿清理与 `GET /v1/admin/attachments`；`/v1/events` 改为有界去重窗口、有界 pending/投递队列、`response.write()` 背压与写超时并可观测 `GET /v1/admin/event-streams`；model-proxy 在每次上游连接时重新执行 host 策略与受校验 DNS lookup/地址 pinning 并拒绝重定向；更新 `SECURITY.md`、ADR-0006/0008、重编 supervisor ADR 为 ADR-0009（旧路径兼容）并新增 ADR 索引与 `docs/CODE-AUDIT-2026-12-25.md`；`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（248 files / 1518 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core smoke、companion verify、runtime image manifest、release hygiene（1568 files）通过；GitHub Release `dev` 资产 digest、Pages `/dev` 在线 manifests/bundles/launcher 与 Release fallback SHA-256/bytes 复核一致；CI run `51728457116`、Pages run `51728457112`、Platform Smoke run `51728457306` 均 success。
- 2026-12-25：修复 Sandbox 重建链路并在重建向导中加入新镜像构建与新镜像选择，发布 dev 通道 companion `0.8.68-dev.1` / core `0.4.65-dev.1`：Broker recreate 明确区分旧容器 `missing`/`stopped`/`running`/`unknown` 且仅对 `stopped` 执行 backup rename，Docker inspect 将数组/空对象/缺 State 映射为 `unknown`、No such object 映射为 `missing`；`apply-settings` 新增 `forceRecreate` 并在 no-op 判断前检查主容器，显式重建或 missing 容器不再静默跳过；PWA 重建面板新增受管 recipe 新镜像构建、本地镜像选择、自动 image ID pin 发现与 asset revision/recipe 提示，修复切换镜像后的 stale pin；新增只读 `POST /v1/images/inspect`（`image.inspect`）及 client/PWA 接线；`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（249 files / 1529 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core smoke、companion verify、runtime image manifest、release hygiene（1572 files）通过；GitHub Release `dev` 10 个资产 digest、Pages `/dev` 在线 manifests/bundles/launcher 与 Release fallback SHA-256/bytes 复核一致；CI run `51758666968`、Pages run `51758666937`、Platform Smoke run `51758666907` 均 success；发布前完成去敏审计。
- 2026-12-25：修复 Sandbox inspect 同名容器/网络碰撞并发布 dev 通道 companion `0.8.69-dev.1` / core `0.4.66-dev.1`：Broker `DockerCliRuntime.inspect()` 改用 `docker container inspect` 并校验容器 `Id`，修复 model-proxy/egress-proxy sandbox 在策略解除移除旧容器后 `docker inspect` 回退解析同名网络导致 `cannot inspect sandbox before apply-settings` 的问题；control-plane 抽出 `canonicalSandboxAgentId()` 统一 apply-settings/batch 的 canonical `sandbox:<name>:<kind>` 身份，Broker `sharedResourceDeleteBlockers()` 返回 canonical Agent ID；正常停止容器不再以 `exited`/`created` 作为 `lastError`；`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（249 files / 1533 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core smoke、companion verify、runtime image manifest、release hygiene（1574 files）通过；GitHub Release `dev` 10 个资产 digest、Pages `/dev` 在线 manifests/bundles/launcher 与 Release fallback SHA-256/bytes 复核一致；CI run `51775828550`、Pages run `51775828513`、Platform Smoke run `51775828503` 均 success；发布前完成去敏审计。
- 2026-12-25：修复 Connector 首条消息在无 ConversationRoute 时因缺少 workspaceId 被 `TaskSubmissionService` 拒绝并发布 dev 通道 companion `0.8.70-dev.1` / core `0.4.67-dev.1`：新增 `resolveConnectorWorkspace()`，按既有 ConversationRoute.workspaceId → Topic 派生 → Connector 显式 `defaultWorkspaceId` → Team Topic → 确定性 per-connector 虚拟默认 Workspace 解析并透传硬范围；`ConversationRoute.workspaceId` 在 Agent/session 变化时保留；User Connector 自动默认 Workspace 以 principal scope 哈希隔离，避免跨外部用户复用 Session preference；Protocol/Registry/PWA 新增 additive `defaultWorkspaceId` 选择与保存/运行时 active 校验；新增 connector workspace routing、首条消息任务提交、Registry/PWA form 回归测试；`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（250 files / 1541 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core smoke、companion verify、runtime image manifest、release hygiene（1577 files）通过；GitHub Release `dev` 10 个资产 digest、Pages `/dev` 在线 manifests/bundles/launcher 与 Release fallback SHA-256/bytes 复核一致；CI run `51789974169`、Pages run `51789974158`、Platform Smoke run `51789974171` 均 success；发布前完成去敏审计。
- 2026-12-26：修复 GitHub Actions `Nightly Docker E2E`（run `51921041789` 等连续 10 次失败）的 Qoder worker 镜像构建问题并发布 dev 通道 companion `0.8.71-dev.1` / core `0.4.68-dev.1`：根因是 `node:24-bookworm` 已含 UID 1000 `node` 用户，Qoder Dockerfile 直接 `useradd --uid 1000 agent` 报 `UID 1000 is not unique`；修复为先 `userdel -r node` 再创建 `agent`，并补充 `SHE_QODER_NPM_REGISTRY` mirror、修正 `qodercn` 指向 `qoderclicn` 与 launcher `$@` 展开；修复 Qoder runtime sidecar 空闲 `resumeSession` 伪造 transcript id 导致首次 prompt `--resume` 找不到源的缺陷；E2E 增加 Qoder 容器 UID/CLI 断言，无凭据 nightly 显式输出 `promptSkipped`/`restartSkipped` 而非伪装真实 prompt 通过；补齐 nightly 全部 10 个 runtime 镜像构建并新增 workflow 防漂移测试；修复 `e2e:model-proxy` 在 rootful Docker runner 下的宿主 UID 挂载兼容，新增排查文档 `docs/20261226-排查-GitHubActions-NightlyDockerE2E失败与Qoder镜像修复.md`；`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（251 files / 1545 tests）、`pnpm pwa:build`、`pnpm qoder:worker-image`、本地 `e2e:runtime-sidecars` 10/10、`e2e:model-proxy`、`build-dev-release.sh`、core smoke、companion verify、runtime image manifest（10/10）与 release hygiene（1580 files）通过；GitHub Release `dev` 10 个新资产 digest、Pages `/dev` 在线 manifests/bundles/launcher 与 Release fallback SHA-256/bytes 复核一致；最终提交 `c8a04fb7` 的 CI run `51947040959`、Pages run `51947040902`、Platform Smoke run `51947040940`（macOS + Windows）与 Nightly Docker E2E run `51947056100` 均 success；发布前完成去敏审计。
