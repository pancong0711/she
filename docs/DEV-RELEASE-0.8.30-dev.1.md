# SHE dev release 0.8.30-dev.1 / core 0.4.27-dev.1

> Channel: `dev`
> Companion: `0.8.30-dev.1`
> Core: `0.4.27-dev.1`
> 主题：2026-12-16 全项目审计修复、多 Agent 闭环、安全收口与发布安全

## 发布内容

本版在 0.8.29-dev.1 基础上，整合 2026-12-16 全项目审计发现的 P0/P1/P2
修复及当时项目中的全部最新功能与修复，重点收口多 Agent 指挥链、多用户/
多 Connector 隔离、审批授权一致性、事件流可靠性、并发与发布安全。

### 多 Agent 闭环与权限边界

- `TaskRunner` 在消费 prompt 时强制合并 `taskId`、`topicId`、`agentSessionId`
  到 runtime metadata，不再依赖调用方传入；新增 TaskWorker → Runtime →
  Team MCP → 子任务树 → `task.report` 集成测试；
- 修复外部 User 命令越权：`/status`、`/cancel` 校验 Topic 的
  `conversationKey` 归属；`/backup` 限制为 Owner/所属 Group；
- `/v1/events` 增加 Connector/Principal/Topic 作用域过滤，非 principal 绑定流
  不再暴露其他会话的用户消息正文；新增 `tail=latest`、事件作用域字段与保留策略；
- 能力矩阵改为与 sidecar `/v1/capabilities` 实际能力取交集，握手失败时
  fail-closed，避免 Coordinator 假绿；
- WorkerGrant、UserAgentGrant 与 AgentGroup 的并发/排队配额进入实际调度路径；
- Worker 调度改为 Topic round-robin，避免首个活跃 Topic 饥饿。

### 审批、授权与并发一致性

- `ApprovalKernel` 增加按 `approvalId` 串行化与存储层 CAS，修复并发
  approve/reject 竞争；
- 审批失败时释放已扣减的 Grant 次数；`TaskExecutionGrant.consume` 改为互斥、
  重读与 CAS，防止并发突破 `maxUses`；
- 并发任务提案审批不再重复创建审批；任务提交配额改为写事务内二次校验；
- 修复 `PromptConcurrencyLimiter.releaseAll` 超发、Worker shutdown 顺序与总超时、
  Mailbox 取消信号传递；
- 修复 `AgentRuntimeManager` 读路径写库与任务提交事务内网络探测；
- 修复 `listByAggregate` 只取最早 N 条、事件聚合查询无 cursor 的问题，并补充
  SQLite v27/v28 复合索引。

### Companion、安全与凭据

- Companion 为每个 Connector 生成独立 scoped token 文件和哈希注册表，并自动迁移
  指向完整控制面 token 的旧 Connector env 文件；
- 启动时生成 0600 安装级 `pairing-token`；非 loopback Origin 的变更请求强制校验
  `x-she-pairing-token`，PWA 支持本机自动获取、Settings 手工配对与
  `?pairingToken=` 一次性写入；
- 共享 token 校验改用 `timingSafeEqual`；Broker host mount 增加敏感目录 denylist；
- 凭据存储与 Approval payload 支持 opt-in AES-256-GCM 加密落盘
  （`SHE_CREDENTIAL_ENCRYPTION_KEY` / `SHE_APPROVAL_ENCRYPTION_KEY`）；
- Model Proxy 增加 DNS 解析后的私网/loopback/metadata 上游 SSRF 拦截。

### 事件流、恢复与发布安全

- Gateway SDK 新增 `FileGatewayEventCursorStore` 与 `cursorFile`，支持断线重连、
  cursor 持久化与事件泵状态观测；
- 新增完整本地状态备份 bundle（主库、approvals、group-backups、配置、
  workspace registry 与凭据目录）及启动恢复；
- 修复长 prompt 缺少 claim lease heartbeat、prompt 前过早标记 delivered；
- 修复 task-class 消息无消费者、DeferredCommunicationWorker 固定 200 条截断、
  旧文件迁移非事务与 sidecar tool-request 登记竞态；
- PWA 新增 `QueryCoordinator` 查询缓存与 mutation barrier，修复旧 GET 覆盖新状态；
- 新增 Windows/macOS Platform Smoke、Nightly Docker E2E workflow 与
  `docs/RELEASE-PROMOTION-CHECKLIST.md`；
- 修复 `notices` 生成日期抖动、PWA layout smoke 无浏览器仍成功等问题，并将
  `notices:check` 纳入 CI。

### 规划与文档

- 新增 `docs/CODE-AUDIT-2026-12-16-FULL-PROJECT.md` 与
  `docs/RELEASE-PROMOTION-CHECKLIST.md`；
- 更新 `docs/TASKS.md`，记录 2026-12-16 审计修复与发布安全门禁。

## 预期结果

升级 Companion + Core 并重启后：

- Coordinator → Worker 委派与 `task.report` 回传链路可携带完整 Topic/Task/Session
  上下文，任务树与委派深度审计正常；
- 多用户共享 Connector 时，用户不能读取或取消其他用户的任务，也不能触发无权限
  的 Group 备份；事件流只向相关 Connector/Principal 投递允许的事件；
- 并发审批、自动审批与 Grant 消费不会突破授权次数或产生相反裁定；
- 事件流客户端重启/断线后可从持久 cursor 续传，默认 `tail=latest` 不再全量重放；
- 非 loopback 浏览器（例如 GitHub Pages）执行变更操作时要求配对令牌；
  本机 `127.0.0.1` / `localhost` 访问继续自动工作；
- 已有 Connector 配置在启动时自动迁移到 scoped token，无需手工改 env；
- SQLite 自动迁移到 v28，原有数据保留。

## 验证

```text
pnpm release:check-versions  ✓ companion=0.8.30-dev.1 core=0.4.27-dev.1
pnpm security:check          ✓
pnpm notices:check           ✓
pnpm typecheck               ✓
pnpm test                    ✓ 189 files / 943 tests
pnpm pwa:build               ✓ (vue-tsc + vite build)
build-dev-release.sh         ✓ (core smoke + companion bundle + PWA build + release hygiene)
git diff --check             ✓
```

## 产物校验值

```text
sha256 core:      955fa654ef62eb68460e6fce96272bb419bec94e2048e63508b61cd4611dc76d
bytes core:       372596

sha256 companion: 4f4803316e370c48d85a94444df453fb4729c8e9065a2af28b6756ff884c0dba
bytes companion:  1751062

sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes launcher:   36006

buildId:          20261217090226
source commit:    2e7cbc655c7ba949878361764e3115cd6025aab3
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

- SQLite schema 升至 v28（自动迁移）；v27/v28 仅新增查询索引，不改变已有表字段；
- 新增 Gateway 事件可选作用域字段（`connectorId` / `principalId` /
  `conversationKey`）与 `SubmitTaskRequest` 可选 `priority` / `risk`，不改变
  Gateway/Agent/Sandbox 协议版本号；
- 非 loopback 浏览器变更请求开始要求安装配对令牌；本机 loopback 与现有直连
  流程保持兼容；
- 凭据与审批加密为 opt-in：未配置对应环境变量时沿用兼容明文格式，配置后新写入
  自动加密；升级后需妥善保存密钥；
- Connector scoped token 自动生成并迁移旧 env 文件；原完整控制面 token 仍仅供
  Companion 本地进程使用；
- 本版不包含新的 Kimi/MCode/ZCode 官方 harness sidecar 适配；现有 OpenCode /
  Qwen / dsh / Qoder 运行时接口保持不变。

## 已知限制

- 多 Agent 团队仍建议作为受控试点使用；完整真实环境矩阵（Docker runtime sidecar、
  飞书/钉钉真机、Windows/macOS、浏览器 layout smoke）需在部署环境继续验收；
- 本版只完成自动迁移与兼容路径，不提供审批/凭据密钥轮换 UI；密钥管理仍由
  环境变量与部署方负责；
- 第三方归因与实际外部 provider 模型质量不在本版范围内。

## 发布状态

- GitHub fixed Release `dev` assets 已上传并覆盖最新 manifests、core/companion
  bundle、launcher 与 `DEV-RELEASE-0.8.30-dev.1.md`；Release 标题与正文已更新；
- Pages dev 通道部署成功；
- Pages workflow run：`49947719300`（success，publish commit `39d2cd0`）；
- CI workflow run：`49947718955`（success，Node 22 / Node 24）；
- Platform Smoke workflow run：`49947718870`（success，macOS / Windows）；
- 已在线下载 core / companion / launcher 并复核 SHA-256、bytes 与 manifests 一致：
  - `https://pancong0711.github.io/she/dev/companion-release-manifest.json`
  - `https://pancong0711.github.io/she/dev/core-release-manifest.json`
  - `https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json`
  - `https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json`
- 远端 `main` 与 `dev` tag 将指向最终发布验证 commit。
