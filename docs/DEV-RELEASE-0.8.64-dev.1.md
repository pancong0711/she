# SHE dev release 0.8.64-dev.1 / core 0.4.61-dev.1

> Channel: `dev`
> Companion: `0.8.64-dev.1`
> Core: `0.4.61-dev.1`
> 主题：Task Origin、取消与运行态恢复、Sandbox 事务与共享拓扑
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

### 1. Task Origin、任务身份与终态信封

- Core `Task` 新增持久化不可变 Origin 列（connector / principal / conversationKey / workspace / agentSession），SQLite schema 升至 **v41**；任务创建与子任务继承写入 Origin，事件流与查询不再用可变路由或 Topic 标签猜测窗口。
- 宿主 Task 身份字段 `title` / `seq` / `parentTaskId` / `rootTaskId` / `sourceAgentId` / `sourceAgentRole` / `resultPath` 全链路透传到 Gateway 任务事件与 PWA。
- 新增 canonical `TaskTerminalEnvelope`，宿主、Gateway、PWA 与 connector 使用同一终态首行；Worker 子任务默认 `summary-only`，显式可见时带 `Worker:` 归属。
- `artifact.created` 事件补齐完整任务身份、workspace/team/session 硬范围与 Origin，避免 Worker artifact 抑制失效或订阅 scope 漏事件。
- 审批事件与 Worker 子任务审批通过 Task Origin 路由；事件流 `eventScopeMetadata()` 仅在唯一匹配时返回 `conversationKey`，歧义 fail-closed。

### 2. 取消、运行态恢复与工具遥测

- 支持卡死 turn 中断、turn watchdog 与 sidecar generation fencing；任务取消与会话释放不再依赖静默等待。
- 新增运行态累计指标（取消、恢复、turn 超时等）与宿主工具调用遥测，按 `toolCallId` 聚合起止时间与耗时。
- 新增 `team_wait_for_task`，复用 DurableWait 阻塞等待委派任务，避免 Coordinator 忙轮询。
- 修复 wait/report 互锁与任务报告处理中的死锁路径；PWA 任务详情展示活跃 turn、等待态与取消入口。

### 3. Sandbox / Broker 事务与共享资源

- Sandbox `apply-settings` 支持单条与批量事务模式；同网络模式族 model-proxy 配置可事务更新并在失败时回滚。
- 新增网络模式族事务迁移、真实 Docker 迁移与回滚 E2E；保留旧 sidecar/capability 并对失败路径输出结构化诊断。
- 新增 policy-only shared mount detach、`pendingRecreate` 恢复与结构化 blocker；shared resource 支持 CRUD、文件写入与 outbox transfer/export。
- DSH 强制可写 overlay、批量停止与 worker image asset revision 标记；model-proxy writers 退出后清理空残留容器且保留用户配置。
- Model Proxy 默认无限配额，规范化 0/null 配额并修复历史 cap，区分本地与上游 429。

### 4. 共享工作区、Team 约束与拓扑图谱

- Agent 个人共享目录与 Team 星型共享空间：Worker 默认仅挂本人 rw 与 Coordinator ro；Coordinator 超过 16 个 Worker 时仅 Coordinator 项返回 `mount_limit_exceeded`。
- Team 成员变更与 Coordinator 切换自动重算绑定；新增跨 Team Coordinator 只读共享后端强约束与过期边自动回收。
- 新增 SharedTopology 只读投影、草稿 Save & Apply 引擎、协作强度布局算法与 PWA 拓扑图谱画布。
- 新增 Team 成员关系聚合端点，PWA Teams 页复用同一数据面。

### 5. PWA 与 Gateway 数据面加固

- Gateway `GatewayMessageResult` 返回 Task Origin `conversationKey`；新增审批/任务事件按 Origin 与唯一路由解析，移除 `find()` 首条猜测。
- Events 页虚拟滚动与 Event Inspector 完整分页；Teams/审计/Task 列表补齐分页竞态保护与切换清理；空白分页参数返回 400，`/claim` 非 POST 返回 405。
- 可协商 GET 增加 ETag / If-None-Match 304；PWA 轮询拆分为统一 operational-health 与页面级数据面，避免长列表重复刷新。
- feishu4dsh connector allowlist 新增 **0.30.0** 为默认 latest：校验其 release tarball SHA-256 与内嵌 `@she/client 0.1.5` / `@she/protocol 0.1.3`；旧 pinned 版本保留可装。

### 6. 同批 public packages

- 同批发布 `v0.1.6-packages.1`：`@she/protocol 0.1.4`、`@she/client 0.1.6`、`@she/gateway-sdk 0.1.4`，包含 Task Origin、终态信封、共享工作区与 Sandbox 事务 API；详见 `docs/RELEASE-0.1.6-PACKAGES.1.md`。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.64-dev.1 core=0.4.61-dev.1
pnpm security:check                      ✓ release hygiene ok
pnpm notices:check                       ✓
pnpm typecheck                           ✓
pnpm test                                ✓ 248 个测试文件 / 1500 个测试
pnpm pwa:build                           ✓
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.61-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.64-dev.1
runtime image manifest                   ✓ 9/10 present (qoder missing in local Docker)
release hygiene (tracked + generated)    ✓ 1557 files scanned
```

## 产物校验值

```text
sha256 core:      d00680fe3e5cdf10f7b05a2d3c2d8527a68029c6c1138499efdba9127412c87d
bytes core:       535357

sha256 companion: e8418d7e40346f0b68245f8a52af67c342c89416c3ee9efc6460e0577b8b2126
bytes companion:  2756235

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 65bc5b354d2debab59e4f5cc1d6c86cc70b51c015b42c68beedb66fbe3dbc3fe
bytes companion manifest:  1201

sha256 core manifest:      23c7fb7f45aff333019712ad0362d1fff355dbc598e160dec72d91adf8505cf4
bytes core manifest:       773

sha256 runtime images:     39b1f51f767a061a7d4cc68ba65e6afe1cdaa6a59b7d800f0ce0e52019052dda
bytes runtime images:      8585

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261225092727
source commit:     1a5c94142ced8af255f0cfbc5aa6f78168134569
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

- 本地构建与校验完成：`pnpm release:check-versions`、`pnpm security:check`、`pnpm notices:check`、`pnpm typecheck`、`pnpm test`（248 files / 1500 tests）、`pnpm pwa:build`、`build-dev-release.sh`、core bundle smoke、companion bundle verify 与 release hygiene（1557 files，含生成产物）均通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.64-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.64-dev.1.md` 与 `DEV-RELEASE.md`；Release asset digest 与本地 staging 逐一一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.61-dev.1` / `0.8.64-dev.1`（buildId `20261225092727`，source commit `1a5c941`），在线 core/companion bundle、launcher 与其 SHA-256/bytes 均与下方校验值一致；
- 同批 public packages `v0.1.6-packages.1` 已发布并在线复核 `she-protocol-0.1.4.tgz` / `she-client-0.1.6.tgz` / `she-gateway-sdk-0.1.4.tgz` 与 `SHA256SUMS` digest 一致；
- Pages `/connectors/0.30.0/feishu4dsh-0.30.0.tgz` 在线镜像 SHA-256 与 companion allowlist pin 一致（`dadc4c51…`）；
- GitHub Release fallback URL 已复核 core/companion manifest、bundle 与 launcher，与 Pages 产物逐字节一致；
- GitHub Actions：发布提交 `2147f32` 的 CI run `51701969765`、Pages run `51701969663` 与 Platform Smoke run `51701969661`（`windows-latest` + `macos-latest`）均 success；
- 发布前去敏检查通过：tracked + generated release hygiene（1557 files）通过，发布说明与解压 bundle 文本未发现真实凭据、租户 ID、附件 ID、内部工单或开发者本地路径。

## 兼容性与已知限制

- SQLite v41 为纯加列迁移；已有任务行 `origin_*` 为 `NULL` 时按 Origin-less 兼容路径处理。
- 新 Gateway / protocol 字段均为 additive optional，不修改 gateway.v1 既有必填项；旧 connector 可继续使用旧 packages 与结构兼容层。
- 无 Origin 的 PWA/后台/历史任务不再合成 Feishu 窗口键，连接器侧会缓冲并输出诊断。
- connector 0.30.0 的 release 资产已按 SHA-256 固定；其自身 pin 仍为 `v0.1.5-packages.1`，新发布 `v0.1.6-packages.1` 留给后续 connector 版本升级 pin。
- 真实租户跨窗口联合验证（双飞书话题共享 Team/Topic、PWA+飞书同 Agent、重连 replay、Feishu+DingTalk 共享 task-fold）仍待真机执行。
