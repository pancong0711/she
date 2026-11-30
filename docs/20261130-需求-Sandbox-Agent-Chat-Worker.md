# 需求：Sandbox Agent 通过 Chat 执行任务

> 日期：2026-11-30
> 状态：第一版实现中
> 目标：先打通一个 sandbox agent 的 Chat → Task → AgentSession → Agent 执行闭环，再扩展到多个 agent。

## 1. 产品结论

SHE 的推荐模型是：

```text
一个 sandbox
  └─ 一个主要 agent runtime 实例
       ├─ 独立 workspace（/workspace）
       ├─ 独立 home / 凭据
       ├─ 独立 CPU / memory / PIDs
       └─ 独立 AgentSession 集合
```

不同 agent 应尽量放在不同 sandbox 中，避免：

- 不同 agent 同时写同一 workspace；
- 一个 agent 的模型 key、登录态或 profile 影响另一个 agent；
- CPU/内存/PIDs 资源互相抢占；
- session state、工具调用和文件产物边界不清；
- 一个 agent 崩溃导致同容器内其他 agent 一起受影响。

需要多个 agent 协作时，不应该把它们塞进一个容器，而应：

```text
Topic
  ├─ AgentInstance A（sandbox A）
  ├─ AgentInstance B（sandbox B）
  ├─ AgentInstance C（sandbox C）
  └─ Task / AgentSession 由 SHE 统一编排
```

这条规则必须出现在 README、Help、Sandboxes 页面和创建表单附近。

## 2. 当前问题

此前 Agent recipe 只完成：

```sh
npm install ... <agent>
exec sleep infinity
```

因此用户看到 sandbox 中安装了 OpenCode，但：

- agent server 没有启动；
- SHE 没有注册这个 sandbox agent；
- Chat 仍只发送给宿主 OpenCode；
- TaskRunner 不读取 task 的 sandbox/agent target；
- AgentSession 只存在于管理表中，没有接入任务执行；
- 所有任务仍由单一宿主 worker 执行。

## 3. 第一版目标（单 sandbox agent 闭环）

### 3.1 Agent 启动

OpenCode recipe 在安装后自动执行：

```sh
opencode serve --service --hostname 0.0.0.0 --port 4096
```

要求：

- 只在容器内监听 4096；
- broker 创建容器时发布 `127.0.0.1:<随机宿主端口>:4096`；
- 不允许直接发布到 `0.0.0.0` 或公网；
- `--service` 写出的凭据文件只保存在 sandbox home；
- PWA 和 task/agent 日志不展示密码值；
- 容器重启后使用同一 home，凭据仍可读取。

### 3.2 Agent Registry（运行时首版）

SHE 需要把 agent 类型与 agent 实例区分：

```text
kind/adapterId: opencode        # agent 类型
host:opencode-default          # 本机实例
sandbox:sbx-research:opencode  # 某 sandbox 中的实例
```

首版 registry 从以下来源动态组装：

- 宿主 OpenCode：Settings 中的 URL / username / credential file；
- sandbox agent：broker sandbox 的 `agentRuntime` 元数据和 published port。

不要求首版新增持久化 AgentRegistration 表；但协议和 UI 必须使用稳定实例 id。

### 3.3 Chat 选择执行目标

Chat 顶部增加：

```text
执行 Agent    [本机 OpenCode / sandbox:sbx-research:opencode]
AgentSession  [新建 session / sess_xxx]
sessionMode   new / reuse / resume
```

规则：

- `new`：为本次任务创建新的 SHE AgentSession；
- `reuse`：复用已有且未关闭的 AgentSession；
- `resume`：恢复 closed/failed AgentSession；
- 同一 AgentSession 不允许并发 prompt；
- Chat 提交后要显示实际 topic、task、agent、session；
- sandbox agent 的 `workspaceKey` 对容器内应是 `/workspace`。

### 3.4 Task target 与执行

Task 至少记录：

```ts
{
  agentId: 'sandbox:sbx-research:opencode',
  agentSessionId: 'session-...',   // SHE 稳定 id
  sandboxName: 'sbx-research',
  sessionMode: 'new' | 'reuse' | 'resume'
}
```

TaskRunner 要求：

1. 按 task.agentId 解析 host/sandbox adapter；
2. 对 sandbox agent 使用 loopback endpoint；
3. 从 sandbox 内读取 service credential；
4. workspace path 使用容器内 `/workspace`；
5. 不把宿主机绝对路径传给容器内 agent；
6. AgentSession 保存 adapter 原生 `externalSessionId`；
7. 后续 `reuse/resume` 通过外部 session id 恢复。

### 3.5 AgentSession 语义

```text
AgentSession.id                 SHE 稳定 id，Task.agentSessionId 指向它
AgentSession.externalSessionId  OpenCode 原生 session id
AgentSession.state              starting / ready / busy / idle / failed / closed
```

- 首次任务创建 SHE session，再创建 OpenCode session；
- OpenCode session id 写入 externalSessionId；
- 同一 SHE session 后续任务调用 adapter.resumeSession(externalSessionId)；
- 任务完成：state=idle；
- 任务失败：state=failed；
- 用户关闭：state=closed；
- 新建 session 不删除旧 session 和旧 task。

## 4. UI 与文案要求

### README

必须明确：

- 推荐一个 sandbox 一个 agent；
- 通过多个 sandbox + Topic 协同；
- sandbox agent 与 host agent 的实例 id 不同。

### Help

必须说明：

- OpenCode recipe 会自动启动服务；
- Chat 可选择 host/sandbox agent；
- AgentSession 的 new/reuse/resume 语义；
- sandbox 模型凭据需要用户配置；
- 旧 sandbox 没有 agentRuntime 信息时需要重建/升级。

### Sandboxes 页面

- 顶部固定提示“一个 sandbox 一个 agent”；
- Agent recipe 显示是否会启动服务；
- 卡片显示 agent endpoint、健康和“可在 Chat 选择”；
- 不把 `agentId` 仅描述为 metadata。

### Agents 页面

- 显示可路由实例表：id、runtime、endpoint、sandbox、health、version、workspace；
- host 与 sandbox 实例使用不同行；
- 禁止只显示一个全局 OpenCode。

## 5. 安全边界

- broker 仍是唯一 Docker socket owner；
- agent port 只绑定 `127.0.0.1`；
- sandbox 内 OpenCode service credential 只由 core 在需要时读取；
- PWA API 不返回密码；
- 不自动扫描并信任容器内任意监听端口；
- 只对已知 recipe、显式 `agentRuntime` 的 sandbox 自动注册；
- 未知 recipe 需要用户显式配置和确认；
- 不在日志、事件、artifact、错误详情中写 secret。

## 6. 兼容与迁移

- 旧 sandbox 没有 agentRuntime 元数据或 published port，不能直接作为 Chat 目标；
- 需要重建 sandbox，或在后续版本提供显式升级/重建端口能力；
- 旧 task 的 `agentSessionId` 可能是 adapter 原生 session id；
- 新 task 必须写入 SHE AgentSession id；
- 对 legacy 值解析失败时应给出明确错误，不静默创建错误 session。

## 7. 分阶段计划

### Phase 1：单 sandbox agent Chat 闭环

- [x] OpenCode recipe 自动启动 agent server；
- [x] broker 发布 loopback 随机端口并暴露 agentRuntime 视图；
- [x] 运行时 Agent Registry（host + sandbox）；
- [x] Chat agent/session 选择器；
- [x] `POST /v1/tasks` 写入 agent/sandbox/session target；
- [x] TaskRunner 按 target 选择 adapter；
- [x] AgentSession 保存/复用/恢复 externalSessionId；
- [ ] 真实 sandbox OpenCode prompt 真机验收；
- [ ] 模型 provider/credential 配置引导；
- [ ] 旧 sandbox 升级提示。

### Phase 2：多个 agent

- [x] 运行时多 adapter 调度（worker 按 task.agentId 解析 host/sandbox）；
- [x] per-session / per-agent / parallel lane；
- [x] 同一 AgentSession 的硬并发屏障；
- [x] worker 并发 claim loop（`SHE_WORKER_CONCURRENCY` / Settings concurrency）；
- [x] Chat 可选择多个 sandbox agent；
- [ ] AgentRegistration 持久化与 enable/disable；
- [ ] Topic 中配置多 agent 路由策略；
- [ ] 任务重试/切换 session；
- [ ] Agent/Sandbox/Task 全链路详情与审计。

### Phase 3：运行体验

- [ ] Sandbox 详情日志与 agent 启动诊断；
- [ ] 模型/凭据配置向导（只保存引用，不显示值）；
- [ ] agent 健康历史；
- [ ] session 切换/重命名/清理策略；
- [ ] 多 agent 协作和 fan-out。

## 8. 验收标准

1. 创建 OpenCode recipe sandbox 后，agent 服务自动启动；
2. Sandboxes/Agents 页面显示 `sandbox:<name>:opencode`、endpoint 和 health；
3. Chat 可以选择该实例并提交任务；
4. Task 记录正确的 agentId、agentSessionId、sandboxName；
5. Worker 通过 sandbox endpoint 执行，workspace 使用 `/workspace`；
6. 同一个 AgentSession 的第二个任务复用同一个 OpenCode externalSessionId；
7. 选择新建 session 后产生新的 SHE session 和 OpenCode session；
8. PWA 不显示 credential value；
9. host OpenCode 与 sandbox OpenCode 同时存在时不会串线；
10. Vitest、tsc、vue-tsc 和真实 bundle 构建通过。
