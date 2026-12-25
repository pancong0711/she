# 2026-12-25 排查：策略解除后的 pendingRecreate、无启动键与 Agent ID 识别

> 状态：现象与代码证据已记录；2026-12-25 已实施 broker recreate 修复与 PWA 自动发现 image SHA（见第 9 节）。
> 现场 sandbox：`sbx-codex-small-fb6827a1`（Codex ACP）
> 相关版本：SHE 0.8.64–0.8.67 附近更新之后

## 1. 现象

旧 sandbox 卡片显示：

- `status = pending`
- `pendingRecreate = true`，`pendingRecreateReason = policy_detach_stopped`
- `image = she-agent-codex-acp:2.16.1`
- `image ID = sha256:5d34f3846011...`，状态 `pinned`
- `agent image = codex-acp@2.16.1`
- `agent = codex · stopped`
- `model proxy = running`
- 页面没有“启动”按钮，只保留“应用设置 / 重建”等入口
- 点击“查看容器日志”返回：

```text
HTTP 502: {"ok":false,"error":{"code":"invalid_request","message":"docker logs failed: Command failed: docker logs --tail 201 she-sbx-codex-small-fb6827a1
Error response from daemon: No such container: she-sbx-codex-small-fb6827a1 ..."}}
```

尝试单条“应用设置 / 重建”时，此前还观察到：

```text
docker start failed: ... No such container: she-sbx-codex-small-fb6827a1
```

## 2. 现场操作顺序（用户描述）

1. 一键停止了 sandbox。
2. 从 PWA 完成 SHE（Companion/Core/PWA）升级。
3. 为整理重复的共享文件夹，执行了策略解除（policy detach），并删除了部分用户自建的共享文件夹。
4. 准备启动 sandbox-agent，发现没有“启动”按钮。
5. 尝试单个 sandbox 的“应用设置 / 重建”，遇到上述报错。
6. 点击容器日志，看到 `No such container`。

## 3. 已确认的代码行为

### 3.1 容器不存在与 `pendingRecreate` 是策略解除的预期结果

相关入口：

- `apps/control-plane/src/shared-workspace-service.ts:246-310` `detachPolicy()`
- `apps/broker/src/service.ts:1241-1330` `detachSharedMountsPolicyOnly()`
- `apps/broker/src/service.ts:4991-4995` `viewOf()`

代码链路：

1. 对已停止 sandbox 执行策略解除时，调用 broker `detachSharedMountsPolicyOnly()`；
2. broker 先移除旧的已停止主容器（避免旧容器继续持有已删除共享目录的 bind mount）；
3. 从 `record.spec.sharedMounts` 中移除目标挂载；
4. 保留 sandbox 记录、`home/cache/inbox/outbox/scratch`、Workspace 与共享目录源数据；
5. 写入 `pendingRecreate: true` 与 `pendingRecreateReason`；
6. 当 sandbox 原本就是 stopped 时，reason 固定为 `policy_detach_stopped`（`shared-workspace-service.ts:302`）；
7. `viewOf()` 在 `pendingRecreate=true` 时把状态投影为 `pending`。

因此现场卡片中的：

```text
pending / pendingRecreate / policy_detach_stopped / No such container
```

三者完全吻合，说明这次缺失容器来自“停止后策略解除”的预期行为，**不是数据目录被删**。

注意：策略解除只移除了主容器，不保证同步移除 model-proxy sidecar，所以卡片上 `model proxy = running` 可以是正常残留状态；后续 start/recreate 会走 sidecar reconcile。

### 3.2 启动和日志为什么失败

- `apps/broker/src/service.ts:4007-4019`：`start()` 遇到 `pendingRecreate` 会直接返回 `conflict`（`code: pending_recreate`），不会尝试拉起旧容器。
- `apps/broker/src/service.ts:4049-4060`：`restart()` 同样拒绝 `pendingRecreate`。
- `apps/broker/src/docker-runtime.ts:430`：日志接口直接执行 `docker logs`；容器已不存在时 Docker 返回 `No such container`，最终被包装为 `docker_failed` 并在 PWA 上映射为 502。
- PWA `apps/pwa/src/pages/SandboxesPage.vue:1978` 的启动按钮条件为：

```text
(status === stopped || failed || unknown) && !sandbox.pendingRecreate
```

因此 `pendingRecreate=true` 时隐藏“启动”按钮是有意设计，并非只针对“旧 sandbox”的 ID 判断；只是因为旧 sandbox 更容易被共享目录策略解除标记为 pending。

### 3.3 单条“应用设置 / 重建”与 `docker start failed` 的关系

正常路径下，`pendingRecreate` sandbox 应由“应用设置 / 重建”触发：

- control-plane `POST /v1/sandboxes/:name/apply-settings`
- broker `applySettings()` -> `recreate()` 创建临时替代容器、验证后 rename 为正式容器，并清除 `pendingRecreate`
- 然后才 `start()`

其中：

- `apps/broker/src/service.ts:3559` 会把 `pendingRecreate` 视为一项 applied change，因此不会因为其它设置相同而跳过重建。
- 如果镜像 pin 与本地当前镜像不一致，`recreate()` 会在创建临时容器前拒绝（`image ID mismatch` / `asset revision mismatch`），此时旧容器本来就不存在，sandbox 仍然保持无容器状态；随后任何 `start()` 都会得到 `No such container`。
- 如果实际错误是“应用设置接口成功重建后，紧接着 start 报 No such container”，那属于异常路径，需要通过 audit 判断是否出现 `sandbox.container_recreated` 后紧跟 `start_failed`。

当前现场证据不足以唯一确定 `docker start failed` 是发生在“recreate 失败后的另一次 start 调用”，还是“recreate 返回成功但 start 时容器不存在”。需要用 broker audit 确认：

```sh
SHE_HOME="${SHE_HOME:-$HOME/.local/share/she}"
AUDIT="${SHE_BROKER_AUDIT:-$SHE_HOME/state/broker/audit.jsonl}"

grep 'sbx-codex-small-fb6827a1' "$AUDIT" | tail -n 100
```

重点检查事件顺序：

- `sandbox.shared_mounts_policy_detached`
- `sandbox.container_recreated`
- `sandbox.container_recreate_failed`
- `sandbox.settings_applied`
- `sandbox.settings_apply_failed`
- `sandbox.rollback` / `sandbox.rollback_failed`
- `sandbox.model_proxy_sidecar_recreated`

同时核对本地镜像 ID 是否仍等于记录中的 pin：

```sh
docker image inspect she-agent-codex-acp:2.16.1 \
  --format '{{.Id}} {{json .RepoDigests}} {{json .Config.Labels}}'
```

如果本地镜像 ID 已不是 `sha256:5d34f3846011...`，则 recreate 会先被 pin 校验拦截；此时需要显式填当前 image ID 或使用新构建镜像后重建。

## 4. Agent ID 识别确认

### 4.1 当前同时存在两套 Agent 标识

| 标识 | 示例 | 用途 |
|---|---|---|
| `SandboxView.agentId`（legacy / recipe 元数据） | `codex-acp` | 记录来源 recipe、兼容旧字段；卡片显示为 `recipe` |
| canonical runtime Agent ID | `sandbox:sbx-codex-small-fb6827a1:codex` | AgentRuntimeManager、TeamGroup 成员、SharedWorkspace binding、personal shared folder hash、共享挂载归属 |

canonical ID 的生成位置包括：

- `apps/control-plane/src/agent-runtime-manager.ts:763`：`sandbox:${sandbox.name}:${runtime.kind}`
- `apps/control-plane/src/team-agent-provisioning-service.ts:88`
- `apps/control-plane/src/sandbox-batch-lifecycle-service.ts:94-97`

### 4.2 最近更新引入的 ID 识别不一致

确认存在以下不一致，属于代码缺陷：

1. **`SandboxSettingsService.canonicalAgentId()` 优先取 recipe ID**
   - 位置：`apps/control-plane/src/sandbox-settings-service.ts:92-97`
   - 当前实现：
     ```ts
     const explicit = sandbox.agentId?.trim()
     if (explicit !== undefined && explicit !== '') return explicit
     const kind = sandbox.agentRuntime?.kind?.trim()
     return kind === undefined || kind === '' ? undefined : `sandbox:${sandbox.name}:${kind}`
     ```
   - 实际运行中的 sandbox 常有 `sandbox.agentId = codex-acp` 且 `agentRuntime.kind = codex`，因此这里返回 `codex-acp`，而不是 `sandbox:sbx-...:codex`。
   - 影响：
     - `hasActiveAgentWork('codex-acp')` 无法命中真实 Agent 的 busy session/task，可能在 Agent 忙碌时误判空闲；
     - `refreshSharedMounts` 调用 `planAgentMounts('codex-acp')`，会把 recipe ID 当作 Agent ID，导致 `agent not found`、个人共享目录 hash 错误或空挂载；
     - audit/invalidateSessions 中的 `agentId` 元数据错误。
   - 回归来源：`27e116d0 feat(sandbox): add transactional apply-settings coordinator`。
   - 现有测试使用 `agentId: 'agent-a'` 且 `agentRuntime.kind: 'dsh'`，没有覆盖“recipe ID 与 canonical ID 不同”的真实形态，因此没有拦截。

2. **共享资源删除阻塞项返回 recipe ID**
   - 位置：`apps/broker/src/service.ts:1210` `sharedResourceDeleteBlockers()` 返回 `agentId: sandbox.agentId`。
   - `SharedWorkspaceDeletionBlockerView.agentId` 下游被当成 canonical Agent ID 使用：
     - `apps/pwa/src/components/SharedWorkspacePanel.vue:422-423` 直接把 `blocker.agentId` 传给 `detachSharedWorkspacePolicy()`；
     - `apps/control-plane/src/shared-workspace-service.ts:246-285` `detachPolicy()` 用 `getAgent(agentId)` 查找 Agent。
   - 当 `sandbox.agentId = codex-acp` 时，可能出现 blocker 显示名称解析失败、`detachPolicy` 报 `agent not found`、running 状态下的 `hasActiveAgentWork` 探针用错 ID。
   - PWA 的 binding 行“解除”按钮在 plan blocker 匹配失败时会回退到 `blockerForBinding()` 的 canonical `binding.agentId`，因此部分入口仍可工作，导致问题表现不一致。

3. **批量生命周期使用的是正确 canonical ID**
   - `apps/control-plane/src/sandbox-batch-lifecycle-service.ts:94-97` 只从 `sandbox.agentRuntime.kind` 生成 `sandbox:<name>:<kind>`，不读取 `sandbox.agentId`。
   - 这进一步说明两处 helper 语义不一致。后续应统一为一个共享实现。

### 4.3 对本次故障的归因

- **直接原因**：停止后执行策略解除（`policy_detach_stopped`）移除了旧主容器并标记 `pendingRecreate`；PWA 因此隐藏启动按钮，日志接口因此 502，`start` 因此报 `No such container`。
- **不是本次容器缺失的直接原因**：Agent ID 识别不一致。
- **但确实是最近更新引入的真实缺陷**：apply-settings 的 Agent ID 识别与批量/Team/shared-workspace 的 canonical ID 不一致。它可能让单条重建中的“刷新共享挂载 / busy 判定”出现额外错误，也会让共享目录删除阻塞面板的 Agent 识别异常。

## 5. 现场恢复步骤（保留数据）

1. **不要删除 sandbox，不要执行 `purge`，不要手动 `docker rm` 数据目录。**
2. 确认持久数据仍在：
   ```sh
   ls -la "$SHE_HOME/sandboxes/sbx-codex-small-fb6827a1"
   ```
3. 确认当前本地镜像与 pin：
   ```sh
   docker image inspect she-agent-codex-acp:2.16.1 \
     --format '{{.Id}} {{json .RepoDigests}} {{json .Config.Labels}}'
   ```
4. 在 PWA 对该 sandbox 打开“应用设置 / 重建”：
   - 镜像保持 `she-agent-codex-acp:2.16.1`（如要升级则填新镜像）；
   - 预检 Agent binary 填 `codex-acp`；
   - 如本地 tag 已被重建导致 image ID 变化，“固定 image ID”填当前 `docker image inspect` 返回的 `sha256:...`；
   - 勾选“应用 / 迁移成功后启动 sandbox”；
   - 执行并等待完成。
5. 如果仍失败，记录完整错误与 audit 事件，不要反复点启动；此时应确认：
   - 是否 image pin mismatch；
   - 是否 `sandbox.container_recreate_failed`；
   - 是否 `refreshSharedMounts=true` 触发了 recipe ID / canonical ID 不一致导致的 `agent not found`。
6. 重建成功后验证：
   - 卡片状态应为 `running`，`pendingRecreate` 消失；
   - 诊断中 `container`、`image`、`image-asset-revision`、`sidecar`、`shared-write-probe` 等检查通过；
   - `/home/agent`、`/workspace`、`/outbox`、`/shared` 数据仍在。

如果需要对多个被打上 `pendingRecreate` 的 sandbox 恢复，当前 `重建全部` 对 `unknown` 状态会跳过；应先逐个确认，或等后续批量恢复能力。

## 6. 后续修复建议（本轮未实施）

### P0：统一 Agent ID 语义

1. 抽出共享 helper，明确区分：
   - `runtimeAgentId(sandbox)`：有 `agentRuntime.kind` 时始终优先返回 `sandbox:${sandbox.name}:${kind}`；
   - `recipeAgentId(sandbox)`：保留 `sandbox.agentId` 作 legacy 元数据，不用于 AgentRuntime/Team/Shared 查询。
2. 修复 `SandboxSettingsService.canonicalAgentId()`，在 `agentRuntime` 存在时使用 `sandbox:<name>:<kind>`。
3. 修复 broker `sharedResourceDeleteBlockers()` 返回的 `agentId`，返回 canonical ID；若 UI 还需 recipe ID，另加独立字段，禁止复用同一字段。
4. 检查 `SharedWorkspaceService.deletionPlan()` 中 `mount` 匹配与 active-work 探针是否始终使用 canonical ID。
5. 增加真实语义测试：
   - sandbox 同时具备 `agentId='codex-acp'`、`agentRuntime.kind='codex'` 时，apply-settings 的 busy 探针、共享挂载刷新、session invalidation、blocker 输出都使用 `sandbox:<name>:codex`；
   - 不再用 `agentId: 'agent-a'` 掩盖 canonical ID 问题。

### P0：pendingRecreate 恢复路径

1. 增加 control-plane 集成测试：`pendingRecreate` 状态通过 `apply-settings` 重建，确认先 `recreate` 后 `start`，并清除 pending。
2. 增加 `missing container + apply-settings` 测试，保证即使没有 pending 且配置无变化，也会强制 recreate，而不是返回 no-op。
3. 如果现场 audit 证实 `recreate` 成功但 `start` 报容器不存在，增加防御性检查并在 start 前 inspect 容器。
4. `GET /v1/sandboxes/:name/logs` 在容器缺失时返回结构化错误（例如 `container_missing` / “请先重建”），避免把 Docker CLI 原始报错包装成 502。

### P1：UX 与可观测性

1. Pending 卡片主操作明确为“重建并启动”，并在结果中提示 `pendingRecreate` 已清除。
2. 单条重建面板在检测到 image pin drift 时，展示 expected vs current image ID，提供显式“使用当前本地镜像并更新 pin”操作，而不是让用户猜测。
3. 共享目录删除阻塞面板显示 canonical Agent ID 与解析后的 Agent 名称，避免 recipe ID 被当作 Agent ID。
4. 批量操作考虑包含 `pending`/`unknown` sandbox 的显式恢复模式。

## 7. 待确认项清单

- [ ] 现场 audit 中 `sandbox.container_recreate_failed` / `sandbox.container_recreated` / `sandbox.settings_apply_failed` 的实际顺序。
- [ ] 现场 `docker image inspect she-agent-codex-acp:2.16.1` 的 image ID 是否仍等于卡片 pin `sha256:5d34f3846011...`。
- [ ] 单条重建时是否勾选了“按 Team/Workspace 当前关系重算共享挂载”；若勾选，记录是否出现 `agent not found: codex-acp`（对应 canonicalAgentId 缺陷）。
- [ ] 其他被策略解除的 sandbox 是否同样处于 `pendingRecreate`，以及它们的 `pendingRecreateReason`。

---

## 8. 2026-12-25 实测补充：具体报错与镜像检查结果

### 8.1 单条“应用设置 / 重建”报错

```text
docker rename failed: Command failed: docker rename she-sbx-codex-small-fb6827a1 she-sbx-codex-small-fb6827a1-old-1798180446322-0ce8916d
failed to rename container: Error response from daemon: No such container: she-sbx-codex-small-fb6827a1
```

### 8.2 镜像检查结果

卡片记录中的 pin：

```text
sha256:5d34f3846011e55f007298ef917ba3fab66ec44db0234ac7a31be432d3310017
```

宿主机当前 `she-agent-codex-acp:2.16.1`：

```text
Id:  sha256:2dc34f7746c5ec8dffdc77d4a39e3fa398dada3b559266e9cf18955ef0210115
RepoDigests: ["she-agent-codex-acp@sha256:2dc34f7746c5ec8dffdc77d4a39e3fa398dada3b559266e9cf18955ef0210115"]
Labels:
  she.agent.id=codex-acp
  she.agent.version=2.16.1
  she.agent.binary=codex-acp
  she.agent.runtime=codex
  she.agent.image-build-mode=runtime-worker
  she.agent.install-prefix=/opt/she/agents/codex-acp/2.16.1
  ...
  （无 she.agent.asset-revision）
```

### 8.3 确认结论

#### A. 镜像 ID 已漂移

- 记录 pin：`sha256:5d34f384...`
- 当前本地同名 tag：`sha256:2dc34f774...`
- 两者不一致，说明 `she-agent-codex-acp:2.16.1` tag 在 sandbox 创建后被重新构建/覆盖。
- 因此：
  - 若重建请求没有显式填写新的 `expectedImageId = sha256:2dc34f774...`，broker 应在 recreate 的镜像 pin 校验阶段直接失败（`image ID mismatch`），不会进入容器创建；
  - 本次已进入创建临时容器并执行到 rename，说明本次请求很可能已经显式提供了新的 image ID，或镜像名有变更导致旧 pin 未继承。

#### B. 当前本地镜像是旧构建，不含最新资产标记

- `she.agent.asset-revision` 是 `3973c456`（2026-12-24 17:04）引入的 runtime-worker 资产 revision 标签。
- 当前使用的构建路径会在构建时计算并写入该 label；缺失证明这个 `2dc34...` 镜像不是由当前版本构建流程产出的，或是在该提交之前构建的旧镜像。
- 结论：**即使容器用 `2dc34...` 重建成功，也不包含更新后的 sidecar/launcher/overlay**。要验证新功能，必须用当前源码/已升级 Companion 重新构建 Codex worker 镜像。

#### C. `docker rename` 报错定位到 broker recreate 的分支缺陷

`apps/broker/src/service.ts:2562-2567` 当前逻辑：

```ts
const previous = await this.options.docker.inspect(record.containerName)
if (previous.state !== 'missing') {
  await this.options.docker.renameContainer(record.containerName, backupName)
  oldRenamed = true
}
await this.options.docker.renameContainer(temporaryName, record.containerName)
```

问题：

1. 第二次 inspect 只把严格的 `'missing'` 当作“无旧容器”；
2. `DockerInspectResult.state` 还有 `'unknown'`（以及 `running` / `stopped`）；
3. 当 inspect 返回 `'unknown'`（例如 inspect 超时、Docker 返回非预期输出、解析失败）时，`previous.state !== 'missing'` 为 true，broker 会尝试 rename 不存在的旧容器，正好得到本次的：

```text
docker rename ... No such container
```

随后进入 catch，清理临时容器，sandbox 继续维持 `pendingRecreate`，没有生成正式容器。

因此，本次 `docker rename` 报错的直接代码缺陷是：**重建流程未区分 `unknown` 与“旧容器存在”**。更深一层的 `unknown` 来源可能是：

- 第二次 `docker inspect` 时 Docker daemon 短暂超时/报错；
- `DockerCliRuntime.inspect()` 对空输出、数组或非容器 JSON 未做结构校验，返回 `unknown` 或不严谨的 `stopped`；
- 存在并发删除旧容器的竞态（但控制面同一 sandbox 有锁，若通过控制面正常操作应被串行化）。

建议修复：

```ts
const previous = await this.options.docker.inspect(record.containerName)
if (previous.state === 'unknown') {
  throw new BrokerError('unavailable', `cannot inspect sandbox container before swap: ${name}${previous.detail ? `: ${previous.detail}` : ''}`)
}
if (previous.state === 'running') {
  throw new BrokerError('conflict', `sandbox container is running during recreate swap: ${name}`)
}
if (previous.state === 'stopped') {
  await this.options.docker.renameContainer(record.containerName, backupName)
  oldRenamed = true
}
// previous.state === 'missing' 时直接跳过 rename
```

同时建议：

- `DockerCliRuntime.inspect()` 验证解析结果必须是对象且包含 `Id`/`State`，否则返回 `unknown` 或 `missing`，不能把数组/空对象当成 `stopped`；
- 在 `sandbox.container_recreate_failed` audit 中记录第二次 inspect 的 `state` 与 `detail`，便于区分 missing / unknown / race；
- 增加单测：
  - 旧容器在第二次 inspect 时返回 `missing`：不调用 rename，直接 rename 临时容器；
  - 旧容器在第二次 inspect 时返回 `unknown`：中止并清理临时容器，不调用 rename；
  - 旧容器为 `stopped`：正常走备份 rename。

### 8.4 当前恢复与升级操作

#### 目标：恢复容器，同时升级到当前代码构建的 Codex worker 镜像

1. **先用当前代码重建 Codex worker 镜像**（不要在旧 `2dc34...` 上继续）：

   ```sh
   pnpm runtime:assets
   # 为了区分旧 tag，建议使用新 tag：
   SHE_CODEX_WORKER_IMAGE="she-codex-acp-worker:0.1.0-$(git rev-parse --short HEAD)" \
     pnpm codex:worker-image
   ```

   验证新镜像必须包含 `she.agent.asset-revision`：

   ```sh
   docker image inspect <新镜像> \
     --format '{{.Id}} {{index .Config.Labels "she.agent.asset-revision"}}'
   ```

2. **如 broker 尚未修复 rename 分支缺陷**，当前无法直接对已不存在的旧容器执行 recreate。可选临时绕过：

   ```sh
   # 仅当已确认 she-sbx-codex-small-fb6827a1 确实不存在时执行
   docker create --name she-sbx-codex-small-fb6827a1 <任一本地镜像> sleep infinity
   ```

   该命令只创建一个不启动的占位容器，不触碰任何持久数据目录；随后再在 PWA 执行“应用设置 / 重建”：

   - 镜像填新构建的 Codex worker tag；
   - 预检 Agent binary 填 `codex-acp`；
   - 固定 image ID 填新镜像的 `sha256:...`；
   - 不勾选“按 Team/Workspace 当前关系重算共享挂载”（避免 `canonicalAgentId` 的 recipe ID 缺陷）；
   - 勾选成功后启动。

   recreate 会把占位容器 rename 成 backup，将新临时容器 rename 成正式名称，成功后再删除 backup。**恢复后应尽快部署 broker 修复并清理这一临时操作流程。**

3. **若不使用临时绕过**：先修复 `apps/broker/src/service.ts` 的 recreate 分支和对应测试，重启 broker 后再执行 PWA “应用设置 / 重建”。

4. 完成后验证：

   ```sh
   docker ps -a --filter 'name=^/she-sbx-codex-small-fb6827a1$'
   ```

   PWA 卡片应恢复 `running`，`pendingRecreate` 消失；诊断中 `container`、`image`、`image-asset-revision`、`model proxy sidecar` 均通过。

### 8.5 本次补充后的结论清单

- [x] 当前本地镜像 `2dc34...` 与 sandbox pin `5d34...` 不一致（image ID drift 已确认）。
- [x] 当前本地镜像缺少 `she.agent.asset-revision`，确认不是当前构建流程/更新后产物，需重建镜像。
- [x] `docker rename ... No such container` 触发点确认在 recreate 第二次 old-container 检查；`unknown` 被误判为旧容器存在。
- [x] 容器不存在仍来自 policy detach + pendingRecreate，数据目录未删除。
- [x] Agent ID 识别不一致（`SandboxSettingsService.canonicalAgentId`、broker deletion blocker `agentId`）仍需修复，但与本条 rename 报错不是同一缺陷。
- [ ] 待部署：broker recreate `unknown/missing/stopped` 分支修复及回归测试。
- [ ] 待部署：canonical Agent ID helper 统一及测试。
- [ ] 待验证：用当前源码重建的新 Codex worker 镜像包含 `she.agent.asset-revision`，且重建后 diagnostics 与新 sidecar 功能通过。

---

## 9. 实施记录：broker recreate 修复 + PWA 自动发现 image SHA

### 9.1 Broker recreate 修复

改动文件：`apps/broker/src/service.ts`、`apps/broker/src/docker-runtime.ts`

1. `recreate()` 第二次检查旧容器状态时不再用 `state !== 'missing'` 粗判：
   - `missing`：跳过旧容器 rename，直接把临时容器 rename 为正式名称；
   - `stopped`：按原流程 rename 到 backup；
   - `running`：拒绝并清理临时容器；
   - `unknown`：明确抛出 `unavailable`，不执行 rename。
2. `DockerCliRuntime.inspect()` 增加返回结构校验：
   - 非对象、数组、`null` 不再被当成 `stopped`；
   - 缺少 `State` 或没有合法 `Running`/`Status` 时返回 `unknown`；
   - `No such object` / `No such container`（不再要求必须包装为 `BrokerError`）统一映射为 `missing`。
3. 回归测试：
   - 旧容器已缺失时 recreate 直接成功，且不尝试 rename 旧容器；
   - 第二次 inspect 返回 `unknown` 时 recreate 失败并清理临时容器，旧容器不被破坏；
   - Docker inspect 返回 `[]` / `{}` / missing / exited 的映射测试。

### 9.2 自动发现新 image SHA

改动文件：

- `packages/protocol/src/sandbox.ts`
- `apps/broker/src/service.ts`
- `apps/broker/src/server.ts`
- `packages/client/src/broker-client.ts`
- `apps/pwa/src/api/broker.ts`
- `apps/pwa/src/pages/SandboxesPage.vue`

实现：

1. Broker 新增只读接口 `POST /v1/images/inspect`（capability `image.inspect`）：
   - 只调用 `docker image inspect`，返回 `available`、`imageId`、`imageDigest` 和过滤后的非 secret `she.agent.*` labels；
   - 不启动探测容器，不修改任何状态。
2. PWA 的“应用设置 / 重建”面板：
   - 打开面板时自动调用 `inspectSandboxImage`；
   - 修改“镜像”输入并失焦时重新检测；也提供“重新检测本地 image SHA”按钮；
   - 当本地 image ID 与 sandbox 当前 pin 不一致时，自动把新 ID 填入“固定 image ID”，并在面板显示：
     `检测到本地镜像已更新：当前绑定 ... → 本地 ...；已自动填入固定 image ID，确认重建后会更新 pin。`
   - 若本地镜像缺少 `she.agent.asset-revision`，或与当前 Companion 的 `expectedAssetRevision` 不一致，显示需要先重建 worker 镜像的警告；
   - 生成 `agentImage` pin 时直接使用检测到的 metadata：`expectedImageId`、`expectedImageDigest`、`expectedAgentId`、`expectedVersion`、`expectedAssetRevision`、`requireMetadata`，避免只更新 image ID 而丢失完整身份信息。

### 9.3 对“重建只有这一栏需要修改是不是”的结论

- 对“**同名 tag 被重新构建，只希望授权使用新 image ID**”的场景：功能上确实只需要更新 `固定 image ID`（`expectedImageId`），其余 image/资源/策略可保持不变；现在该栏会在打开面板/改镜像后自动填入当前本地 SHA。
- 如果切换了镜像名（例如换新 tag），则“镜像”栏也要改；image ID 仍会自动发现并填入。
- 如果当前本地镜像缺少 `she.agent.asset-revision` 或与当前 Companion 期望 revision 不一致，那么只改 image ID 只能恢复/重建容器，**不会让旧 sidecar 变成当前代码版本**；必须先用当前代码重新构建 Codex worker 镜像。
- 仍需显式确认重建：自动发现只负责填写与展示，不绕过 broker 的 fail-closed pin 校验，也不静默替换已 pin 的镜像。

### 9.4 验证结果

- `pnpm build`：通过
- `pnpm typecheck`：通过
- `pnpm --filter @she/pwa build`：通过
- `pnpm test`：248 个测试文件 / 1523 个测试全部通过
- 新增定向测试覆盖：
  - broker recreate missing/unknown 状态；
  - Docker inspect 对 `[]` / `{}` / missing / exited 的解析；
  - `POST /v1/images/inspect` 服务与 HTTP 路由；
  - PWA 自动发现 image SHA 接线。

### 9.5 仍未处理

- `SandboxSettingsService.canonicalAgentId()` 与 shared-resource blocker 的 Agent ID 语义不一致（recipe ID vs `sandbox:<name>:<kind>`）仍待单独修复；
- 在修复前，单条重建仍建议暂不勾选“按 Team/Workspace 当前关系重算共享挂载”。
