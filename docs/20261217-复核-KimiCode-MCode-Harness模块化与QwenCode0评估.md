# 复核：Kimi Code / MCode Harness 适配、模块化重组与 Qwen Code 0 评估

> 日期：2026-12-17
> 状态：复核结论 + 实施规格（待 kimi/mcode 线查看并实施；已吸收 2026-12-17 范围澄清：官方原味优先，worker 默认禁 subagent，不做 SHE 自造 minimal）
> 审核基线：worktree `.worktrees/official-harness-sidecars`，分支 `feat/official-harness-sidecars`（HEAD `81d6773` + Kimi/MCode 未提交实现）
> 收口更新：本文件为规划期复核记录；MCode `mcode-acp-no-subagent` recipe 与 Qwen 0.29.5 `session/close` 实测结果已落地，见 `docs/20261217-收口-KimiMCodeNoSubagent与QwenClose实测.md`。按收口口径，dsh 双模式与 Qwen daemon-http 等 harness 特有实现不强行模块化。
> 关联文档：
> - `docs/20261217-规划-KimiCode-ZCode-MCode-Sidecar-Bridge.md`
> - `docs/20261217-实施-KimiCode-MCode-ACP-Sidecar.md`
> - `docs/20261217-审核-新Harness适配复用与模块化规划.md`
> - `docs/20261216-设计-acp-minimal-profile.md`
> - `docs/ADR-0007-agent-runtime-driver.md`

## 0. 结论摘要

> **本轮范围原则（2026-12-17 确认）：官方原味优先 + Worker 自完成。**
> Sandbox Agent 的目标是尽量原汁原味地运行官方 harness，完整保留其提示词、工具编排、上下文压缩、权限模式与会话优化。Sidecar / bridge 只做 ACP 传输、Team MCP 注入、生命周期、model-proxy 配置和 SHE 运行时接线，**不替官方 harness 重写工具面、system prompt 或自造 minimal**。
>
> - **dsh**：`dsh-acp-minimal` 是 dsh 既有路线，worker/跑分场景会经常使用，继续作为 dsh 的常用模式保留。
> - **SHE general worker 的普遍诉求**：worker 应自己完成任务，不应在 harness 内部再开 subagent 绕过 SHE Task/Topic 记账；这与“Bash-only 工具面 minimal”是两件事。
> - **Kimi**：没有官方 minimal preset，但有官方 `config.toml [tools] disabled` 配置面。默认 Kimi worker recipe 改为 `kimi-acp-no-subagent`：只通过官方配置禁用 `Agent` / `AgentSwarm`，保留 Kimi 官方全部其它工具、prompt、compaction、modes 与 Team MCP。删除此前 SHE 自造 `agent.md` minimal profile / `kimi-acp-minimal` 路线。
> - **MCode**：原生支持 subagent/delegation；源码配置面存在 `agents.default.features.delegation: false`，但未在公开文档承诺。先做真实 `mcode acp` 探针并锁定版本；验证通过后才提供 `mcode-acp-no-subagent`，在此之前保持官方 standard，不默认承诺。
> - **Qwen / ZCode**：未确认公开稳定禁用接口前保持官方 standard，不新增 SHE 自造 minimal。
> - 若未来官方提供正式 minimal / preset 接口，再按原样透传并纳入 E2E，不提前造轮子。

1. **Kimi / MCode 首版 ACP 接入已经能跑通，方向正确，但不能按当前复制方式继续扩展。**
   - 四个 ACP backend（dsh、Qwen、Kimi、MCode）共 2948 行，状态机主体高度同构；Kimi 与 MCode 两个 backend 仅约 54 行差异（约 96.6% 相同）。
   - sidecar 包装、Team MCP 包装、control-plane driver、测试 Fake ACP 进程、Worker 镜像装配也各自重复了 4 份左右。
   - 在接入 ZCode 或继续补齐 sidecar / bridge 能力前，必须先把 **ACP 会话生命周期**下沉为一份共享实现。

2. **前一份审核（`审核-新Harness适配复用与模块化规划.md`）主结论成立，本次复核继续做实并补充了几处遗漏。**
   - 确认：4 份 backend / sidecar / driver / MCP 包装、companion if-chain、broker 1020 行单文件、Fake ACP 重复。
   - 新增：`bin.ts` 环境解析、recipe 成对定义、install 脚本片段、runtime asset 构建脚本、image manifest / E2E 列表同样重复。
   - 新增缺陷：未支持的 `agentPreset` 被静默写入 Session、子进程退出时 pending permission 清理可能向已死进程写入、`PromptConcurrencyLimiter.releaseAll()` 退出时可能破坏并发槽语义、JSON-RPC 错误码全部折叠成 `unavailable`、model-proxy 多路由被 Kimi/MCode/Qwen/Pi writer 静默截断等。

3. **与 dsh-acp / acp-minimal 的功能对齐结论：sidecar / bridge 核心能力基本对齐；worker 默认策略改为“官方配置下禁 subagent”。**
   - **策略 A（worker 自完成）**：dsh-acp-minimal 继续保留；Kimi 默认改为 `kimi-acp-no-subagent`，通过官方 `config.toml [tools] disabled = ["Agent", "AgentSwarm"]` 实现，删除 SHE 自造 `agent.md` minimal profile；MCode 原生有 subagent，`agents.default.features.delegation: false` 先在真实 ACP 上做探针验证，通过前保持 standard。
   - 缺口 B：dsh/OpenCode 的 model-proxy writer 支持多路由；Kimi/MCode（以及既有 Qwen/Pi）只写第一条 route，需在拆分 writer 时修正或显式拒绝。
   - 缺口 C：Kimi / MCode 的 Docker 镜像与真实 E2E 尚未完成；MCode E2E 当前显式跳过 Team MCP 与并发探针，不能据此宣称完整 chat-routable。
   - 缺口 D：诊断真实性不足。Kimi driver 当前固定汇报 `agentPresets: standard,minimal`；MCode/Kimi backend 会接受并回显调用方传入但不支持的 `agentPreset`。修复方向是删除 SHE 自造 preset 口径，改为展示真实的官方 modes 与 worker subagent policy。

4. **Qwen Code 0 不是“之前简单测试可用”的临时状态，而是已经有生产 ACP sidecar 的完整路径。**
   - 默认路径已经是长驻 `qwen --acp` + session-scoped Team MCP + 跨 Session 并发，且已有 Docker E2E 记录；`daemon-http` 已降级为兼容逃生口，`qwen` command recipe 是更旧的兼容路径。
   - 但 Qwen ACP backend（673 行）正是四份复制之一，且 daemon backend（733 行）也重复了共享映射/权限/模型工具函数；Qwen driver 还缺少 model-proxy 诊断。
   - **结论：Qwen ACP 必须纳入共享 ACP backend / sidecar / driver 迁移，不能成为第五份复制；`daemon-http` 按既有退场条件冻结并最终删除，不在本轮继续加功能。**

5. **ZCode 继续暂停。**
   - 先完成共享 ACP 底座与 Kimi/MCode/Qwen/dsh 收敛，再以薄 profile 接入 ZCode；禁止再写第四份（实际将是第五份）可复制 backend。

6. **本轮不改 `she-agent-runtime.v1` 协议。**
   - 所有重构在 adapter / control-plane / companion / broker 内部进行，保持 HTTP/UDS 契约、错误码枚举、Session 事件格式兼容。

## 1. 当前代码与验证基线

### 1.1 规模与重复度

| 模块 | 当前规模 | 重复情况 | 判断 |
|---|---:|---|---|
| `agent-dsh/src/backend.ts` | 665 行 | 与 Qwen/Kimi/MCode 共用会话/队列/权限/Team MCP 主流程 | 迁移到共享 `AcpSessionBackend` |
| `agent-qwen-code/src/acp-backend.ts` | 673 行 | 同上，另有 Qwen `session/load` 与 permission event 差异 | 迁移到共享 + Qwen profile |
| `agent-kimi/src/backend.ts` | 805 行 | 与 MCode 仅 54 行差异 | 迁移到共享，目标 ≤120 行 |
| `agent-mcode/src/backend.ts` | 805 行 | 同上 | 迁移到共享，目标 ≤120 行 |
| 四个 ACP runtime sidecar | 54–93 行/个 | Kimi/MCode 仅类名不同；dsh 只多 mode backend 组装 | 抽 `AcpRuntimeSidecar` + `SessionTeamMcpHost` |
| 四个 MCP server 包装 | 33–37 行/个 | 只差名称/文案；Qwen 多静态 token 兼容 | 抽 `SessionTeamMcpServer`，保留兼容 re-export |
| 四个 control-plane driver | 192–221 行/个 | transport/client/health/createAdapter/diagnostics 骨架同构 | 抽 `SidecarSandboxDriver` |
| `apps/companion/sandbox-agent-image-build.mjs` | 414 行 | `runtimeWorkerSpec()` 按 recipe id 写 if-chain + 重复 launcher 模板 | 改为声明式 registry |
| `apps/companion/sandbox-agent-recipes.mjs` | 503 行 | dsh / Kimi 成对 recipe 重复；容器安装脚本与镜像安装脚本重复 | recipe factory + install helper |
| `apps/broker/src/agent-model-proxy-config.ts` | 1020 行 | 多个配置格式 writer 挤在一个文件 | 拆 `model-proxy-writers/*` |
| 适配器 ACP 测试 Fake | 4 份复制 | `FakeAcpProcess` 各自维护 JSON-RPC 模拟 | 抽共享测试 fixture |

### 1.2 本次复核执行

- 定向执行 8 个测试文件 / 51 个测试（Kimi、MCode、Qwen ACP、dsh mode、broker writer、companion image/recipe）：全部通过。
- 完整 925 项测试与 Docker E2E 沿用现有实施记录；本次环境未重跑 Docker。
- 结论：现有实现“能跑”，问题主要是工程结构、可维护性、诊断真实性与尚未闭环的 E2E，不是立即阻断 Kimi/MCode 本地主路径的故障。

## 2. 与 dsh-acp 的功能对齐评估（worker 自完成策略与官方原味边界）

### 2.1 能力矩阵

| 能力 | dsh-acp | dsh-acp-minimal | Qwen Code 0 ACP | Kimi ACP | MCode ACP |
|---|---|---|---|---|---|
| 官方长驻 ACP 入口 | `dsh --profile acp` | 同左 + overlay patch | `qwen --acp` | `kimi acp` | `mcode acp` |
| session create / resume | new / resume / close | 同左，按 Session 路由两套子进程 | new / load（close 待确认 0.29.5） | new / resume / close | new / resume / close |
| prompt stream / cancel / permission | 有 | 有 | 有 | 有 | 有 |
| usage、tool-call、reasoning 映射 | 共享 helper | 共享 helper | 共享 helper + Qwen permission 差异 | 共享 helper | 共享 helper |
| models list / prompt override | 有 | 有 | 有 | 有 | 有 |
| HTTP Team MCP + session token | 有 | 有 | 有（ACP 路径） | 有（本地真实 E2E 通过） | 注入已实现；Docker E2E 暂跳过探针 |
| 跨 Session 并发 | 有（sidecar 默认 2） | 有 | 有（默认 2，Docker E2E 验证过） | 有（本地真实 harness 验证） | 有（本地验证；Docker E2E 跳过并发探针） |
| model-proxy writer | 有，支持多路由 | 同左 | 有，仅首路由 | 有，仅首路由 | 有，仅首路由 |
| minimal 工具面 | 无 | 有（dsh 既有路线） | 不提供 | 不提供（删除 SHE 自造 `agent.md` minimal） | 无公开 minimal，不提供 |
| worker 禁 subagent | 不支持（non-minimal 下无开关） | 有（minimal overlay 内一并关闭） | 未确认公开开关 | **默认 `kimi-acp-no-subagent`：官方 `[tools] disabled=["Agent","AgentSwarm"]`** | 原生有 subagent；`agents.default.features.delegation:false` 待探针验证，未验证前 standard |
| 同 sidecar 逐 Session standard/minimal | 不支持 | 支持（双 backend + `session.agent-preset`） | 不适用 | 不适用 | 不适用 |
| control-plane `agentPreset` | 仅 `isDshAcpAgent` 放行 | 同左 | 不放行 | 不放行（不是官方 preset） | 不放行 |
| Docker E2E | 已有 | 已有 | 已有 | 待执行 | 镜像待构建；Team/并发探针被跳过 |
| 诊断 `model-proxy` check | 有（`profile-patch`） | 有 | 缺 | 有 | 有 |
| 诊断 subagent/模式真实性 | 按 capability 上报 | 按 capability 上报 | 无 | 报告官方 modes + `subagentPolicy: disabled`（官方 `[tools]`） | 报告 `standard` 或经探针后的 `no-subagent (experimental)`；未验证不宣称 |

### 2.2 需要补齐的差距

#### G1：Worker 自完成策略——dsh 用 minimal，Kimi 用官方 `[tools]` 禁 subagent，MCode 先探针

**产品语义：**
- SHE 的普通 worker 应尽量自己完成任务，不在 harness 内部再开 subagent，避免绕过 SHE 的 Task/Topic/Team 记账。
- “禁止委派（no-subagent）”与“Bash-only minimal 工具面”分开处理：
  - 前者保留官方 prompt、普通编码工具、压缩与 modes，只关闭派发 subagent 的工具；
  - 后者只有官方明确提供 minimal 预设时才采用，不由 SHE 替官方重写。

**dsh：**
- `dsh-acp-minimal` 继续保留。它同时完成了工具面收窄与内部 subagent/工作流关闭，worker/跑分场景会经常使用，是 dsh 既有能力，不作为其他 harness 的统一模板。

**Kimi：**
- 源码/文档核对：Kimi `2.10.1` 没有官方 minimal preset；ACP modes 只有权限/Plan 模式 `default / plan / auto / yolo`，不是工具面模式。
- Kimi 的 subagent 派发工具是 `Agent` 和 `AgentSwarm`；`TaskList` / `TaskOutput` / `TaskStop` 是后台任务控制，不应一并禁。`TowerExec` 属实验性 Tower 功能，默认关闭。
- **默认 Kimi worker recipe 定为 `kimi-acp-no-subagent`**，通过官方 `config.toml` 配置：
  ```toml
  [tools]
  disabled = ["Agent", "AgentSwarm"]
  ```
  - 这是官方 global tool switch：对模型工具展示和执行前都生效，并与 agent profile 取交集；
  - 不替换 system prompt、不写 `agents/agent.md`、不裁剪 Read/Write/Edit/Bash 等官方工具；
  - `mcp__she_team__*` 不受影响；
  - 比 User 级 `agent.md` 更不易被 Project 级同名文件绕过（需真实 ACP 探针确认）。
- 删除当前未合并的 `packages/adapters/agent-kimi/src/minimal-profile.ts`、`SHE_KIMI_AGENT_PRESET`、`kimi-acp-minimal` recipe / launcher / image / 文档与对应测试；不要再用 Bash-only + 自写 prompt 的 SHE minimal 路线。
- 若后续仍需纯官方 standard Kimi（例如做对比或非 worker 角色），可另设 `kimi-acp-standard`；当前若只维护一条 Kimi recipe，就以 `kimi-acp-no-subagent` 作为默认。
- 配置合并必须保留用户已有 `[tools]` 字段：不能追加重复的 TOML `[tools]` 表，必须与已有 `enabled` / `disabled` 数组合并，并保证幂等。

**MCode：**
- 原生支持 subagent/delegation：内置 `task` 工具、Explore 等 subagent，ACP 还暴露 `mcode/session/delegation/*` 扩展。
- `0.8.8` 源码中存在配置面：
  ```yaml
  agents:
    default:
      features:
        delegation: false
  ```
  代码中 `features.delegation` 直接控制 `task` 工具启用；包内 `configs/data-minimal.yaml` 使用同一结构。
- 但这些字段未出现在公开 README 中，`data-minimal.yaml` 也标注为内部基线；属于“源码支持、文档未承诺”。
- **决策：先做真实 `mcode acp` 探针验证**：
  1. 写入 `agents.default.features.delegation: false` 后，通过 mock provider 抓 tool schema，确认 `task`/delegation 工具消失；
  2. 普通编码工具、PTC、Team MCP、model catalog、compaction、restart resume 正常；
  3. 锁定 MCode 版本并增加配置契约测试。
- 验证通过后再提供 `mcode-acp-no-subagent`；在此之前 MCode 保持官方 standard，不默认宣称 no-subagent。

**Qwen / ZCode：**
- 未确认公开稳定的工具/委派关闭接口前保持官方 standard；不做 SHE 自造。

**共享层边界：**
- `AcpSessionBackend` 不承载 worker 策略，也不定义 minimal/preset；worker 禁委派通过 recipe / 官方配置 writer / sandbox 角色策略层实现。
- `agentPreset` 仅在官方明确提供 ACP mode/preset 时透传；未声明时拒绝或忽略，不写入虚假 `RuntimeSessionView`。

#### G2：model-proxy 多路由支持

- 当前 `configureAgentForModelProxy()` 计算了 `configuredRoutes`，但只把 `configuredRoutes[0].models` 和 `input.endpoint` 传给 Kimi/MCode/Qwen/Pi writer；这些 writer 只配置第一条 route，**静默丢弃其余凭证路由**。
- dsh / OpenCode writer 已按路由生成 provider；这是 dsh-acp 与 Kimi/MCode 的真实功能差距。
- 修复要求：writer 接收 `routes: readonly ResolvedAgentModelRoute[]`；能支持的格式按 `providerKey` 全部写入；暂不支持的格式必须返回 `preserved` 或明确 warning，禁止静默只写第一条。

#### G3：MCode / Kimi 的 Docker E2E 闭环

- `scripts/e2e-runtime-sidecars.mjs` 中 MCode 设置了 `skipTeamToolProbe: true` 与 `skipConcurrencyProbe: true`。
- 这意味着当前 Docker 级验收不能证明 MCode 的 Team MCP 与并发；只能证明本地 spike。
- 需要在 mock provider 中支持 MCode 的 `tool_search`/PTC 工具发现路径，再打开两项探针。
- Kimi `kimi-acp-no-subagent` 镜像要在 Docker E2E 中额外抓取 tool schema，验证 `Agent` / `AgentSwarm` 消失、其它官方工具与 Team MCP 保留。
- MCode 的 `agents.default.features.delegation: false` 探针先在本地真实 `mcode acp` 完成，再决定是否进入 Docker E2E 默认矩阵。

#### G4：诊断必须反映真实能力

- Kimi `createSession` / MCode `createSession` 当前会把 `input.agentPreset` 原样写进 `RuntimeSessionView`，即使该 sidecar 不支持该 preset。
- Kimi driver 固定返回 `agentPresets: standard,minimal` 和 `agent-preset: ok`，与“删除 SHE 自造 minimal、Kimi worker 用官方 `[tools]` no-subagent”的决策冲突。
- 共享 backend 只在 profile 声明 **官方支持的 preset/mode** 时接受 `input.agentPreset`；未声明时直接 `invalid_request`（或忽略且不写入 view）。
- Kimi driver 应展示真实信息：官方 ACP modes（`default/plan/auto/yolo`）、worker policy `subagentPolicy: disabled (official [tools])` 或 standard；不再展示 fake `standard,minimal`。
- MCode driver 在探针通过前展示 `subagentPolicy: standard/unsupported`；通过后才展示 experimental no-subagent，不夸大。

#### G5：模型元数据不要写死

- Kimi writer 对所有模型固定 `max_context_size = 128000`；
- MCode writer 对所有模型固定 `reasoning: true` 与 `thinking_config.default_value = "true"`。
- 这些值在非推理模型或不同上下文长度模型上可能错误。应至少使用 route 的 `models[].name/efforts` 元数据；无法判断时不写死，交由上游默认。

#### G6：能力/端口元数据集中化

- `AgentRuntimeManager.driverFor()` 硬编码端口 4100–4105；
- `agent-capability-profile.ts` 又硬编码 4100–4103，并逐个 `if (kind === ...)`；
- 新增 harness 需要改多个文件，容易漏。
- 统一由 sidecar 运行形态（`mode === 'http'` / `healthPath === '/v1/health'`）与 driver registry 判定，不再维护端口号白名单。

## 3. 本次复核新增发现（缺陷与风险）

| ID | 级别 | 位置 | 问题 | 影响 | 处理 |
|---|---|---|---|---|---|
| SH-1 | P0 | 四个 ACP backend 的 `cancelPendingInteractions()` | 子进程退出后 `onProcessExit` 未清除 pending permission；随后 prompt `finally` 再次调用 `cancelPendingInteractions()`，对已死 transport 执行 `writeMessage()` 会抛 `unavailable`，污染终态流 | 边界情况下 prompt 结尾重复 error / 未正常关闭 | 共享 backend 清理 pending interaction 时先判断 transport 是否运行；写失败吞掉并记录诊断 |
| SH-2 | P0 | `PromptConcurrencyLimiter.releaseAll()` + `onProcessExit()` | 子进程退出时调用 `releaseAll()` 会把 active 置 0 并唤醒全部 waiter；waiter 恢复后不重新占用槽位，多个排队 prompt 可越限并发，甚至在自动重启子进程后同时执行 | 并发上限失真，可能触发上游限流/串线 | child exit 时不要 `releaseAll()`；关闭 active queue 让每个 prompt 的 `finally` 正常释放槽位。若需强制失败，由 limiter 提供 `failWaiters()` 语义并补单测 |
| SH-3 | P1 | `acp-transport.ts` | JSON-RPC 错误除 `-32601` 外全部映射为 `unavailable`；未识别 `-32000 authRequired`、`-32602 invalid params`、cancel 等；`close()` 只发 SIGTERM，超时后无 SIGKILL | 认证/参数错误不可诊断；卡死子进程可能残留 | 统一 `mapAcpRpcError()`：`-32000 -> unauthorized(authRequired)`、`-32602 -> invalid_request`、`-32601 -> capability_missing`；关闭增加 SIGKILL 兜底 |
| SH-4 | P1 | `AcpProcessTransport.getSensitiveTokens` 调用方 | 只脱敏 Team session token；未包含 `SHE_MODEL_PROXY_API_KEY` 等可能进入子进程 stderr 的敏感值 | provider/capability token 可能进日志 | backend 增加 `sensitiveEnvKeys` 或 profile hook，将非空 secret 值加入 redaction |
| KM-1 | P0 | Kimi/MCode `createSession()` | 无条件把 `input.agentPreset` 写入 Session view，但 backend 实际不执行 preset | 调用方会看到虚假 preset | 共享 backend 仅接受 profile 声明的官方 preset/mode；未声明时拒绝且不写入 view |
| KM-2 | P0（范围） | `agent-kimi/src/minimal-profile.ts`、`kimi-acp-minimal` recipe / launcher / image；Kimi driver 的 `agentPresets` 诊断 | 属于 SHE 自造 agent profile / minimal 预设，偏离“原汁原味运行官方 harness”；且替换 system prompt、收窄 Bash-only 与官方工具设计不一致 | 维护成本、语义偏差、误导诊断 | 删除 SHE minimal 路线；Kimi worker 默认改为 `kimi-acp-no-subagent`，仅用官方 `config.toml [tools] disabled=["Agent","AgentSwarm"]` 禁委派，保留官方 prompt/工具/压缩/modes |
| KM-3 | P1 | `scripts/e2e-runtime-sidecars.mjs` | MCode 跳过 Team MCP 和并发探针；Kimi Docker 镜像构建未跑 | 不能宣称 MCode 完整 chat-routable | 实现 MCode PTC/tool_search mock，打开探针；Kimi no-subagent E2E 额外验证 tool schema；在 Docker 主机跑 Kimi/MCode 全矩阵 |
| KM-6 | P1 | MCode `agents.default.features.delegation` / `agents.default.tools` | 源码支持 delegation/工具配置，但公开 README 未承诺，内部 `configs/data-minimal.yaml` 也不是公开 preset | 依赖内部字段会在升级时漂移 | 先在真实 `mcode acp` 探针验证 `features.delegation: false`；锁版本 + 配置契约测试；通过前保持 standard，不默认宣称 no-subagent |
| KM-7 | P1 | Kimi `config.toml` 合并逻辑 | 现有 Kimi writer 只管理 `providers` / `models`，没有 `[tools]` 表合并能力；直接追加会产生重复 TOML 表或覆盖用户 disabled 配置 | worker no-subagent 配置无法安全落地 | 增加幂等 TOML `[tools]` 合并：保留用户 `enabled/disabled`，仅追加/确保 `Agent`、`AgentSwarm` 在 `disabled` 中；禁止重复表 |
| KM-4 | P1 | `agent-model-proxy-config.ts` Kimi/MCode/Qwen/Pi writer | 多路由只取第一条 | 多 provider/多凭证 sandbox 模型不可见 | 见 G2：writer 接口改为 route-aware，并补多路由测试 |
| KM-5 | P2 | Kimi/MCode writer | 硬编码 `max_context_size=128000`、`reasoning=true/thinking_config` | 模型配置失真 | 使用 route model metadata 或省略，不猜 |
| QW-1 | P1 | `agent-qwen-code/src/acp-backend.ts` `loadModelCatalog()` | 无 live session 时创建辅助 `session/new` 后未显式关闭/追踪；当前依赖子进程退出清理；且不清楚 0.29.5 是否支持 `session/close` | 长驻进程语义不清晰、升级风险 | 先实测 0.29.5 是否支持 `session/close`；支持则 profile 开启 close 并追踪辅助 session；不支持则在 capability/诊断中明确，并保证缓存只建一个 |
| QW-2 | P1 | `agent-qwen-code/src/mcp-server.ts` + ACP sidecar | ACP 路径使用 session bearer token，但 MCP server 仍开启 `allowQueryToken: true`（为 daemon 兼容） | token 可能出现在 URL/访问日志 | 共享 `SessionTeamMcpServer` 默认关闭 query token；仅 daemon-http 兼容路径显式开启 |
| QW-3 | P2 | Qwen ACP `applyModelSelection()` / `listModels()` | 只从当前 `configOptions` 找模型，不回退缓存 catalog；每次 createSession 无条件覆盖 `modelCatalog`（哪怕返回空） | 模型目录为空时 list/override 行为与 Kimi/MCode 不一致 | 共享 `AcpSessionBackend` 统一“响应 catalog 非空才更新缓存 + selection 回退 catalog” |
| QW-4 | P2 | Qwen ACP `createSession()` | `input.model` 设置失败时只撤销 token，不删除/关闭已创建的 ACP session；`disposeSession` 也不发 `session/close` | 可能遗留 session | 与 QW-1 一起确认 close 能力；失败路径统一走 `profile.closeSession`（best-effort） |
| QW-5 | P2 | `agent-qwen-code/src/backend.ts`（daemon）与 `runtime-sidecar.ts` | daemon backend 自建 `objectValue/stringValue/permissionOptions/sameModel/event mapping`；sidecar 通过 `this.backend['options']` 读取私有字段 | 与共享 helper 漂移；类型绕过脆弱 | daemon 路径冻结功能，改用共享纯 helper；sidecar 显式持有 `teamToolsEnabled` 字段 |
| QW-6 | P2 | `qwen-code0-driver.ts` | 缺少 model-proxy 检查与诊断 info；`credentialRef` 只含 `.qwen`；recipe `qwen-code-0` 0.29.5 与旧 `qwen` recipe 0.29.1、文档 0.29.1 不一致 | 诊断不完整、版本口径混乱 | 纳入 driver base；补 model-proxy check；统一文档/recipe 版本口径 |
| CP-1 | P2 | `agent-runtime-manager.ts`、`agent-capability-profile.ts`、`sandbox-agent-image-build.mjs` 等 | sidecar 端口与 kind 列表在 3+ 处手工维护 | 新 harness 易漏、测试口径漂移 | driver registry + 运行形态判定（见 G6） |
| SC-1 | P2 | `scripts/build-*-runtime-asset.sh`、`build-*-worker-image.sh`、`runtime-image-manifest.mjs`、`e2e-runtime-sidecars.mjs` | 每个 harness 在 5 个脚本/清单中重复登记 | 工具重复、发布检查漂移 | 单一 `runtime-worker-registry.mjs` 驱动构建、manifest、E2E、asset 构建 |
| DOC-1 | P2 | `AGENT-RUNTIME-RECIPES.md` 等 | “三者都使用…”措辞未随 5 个 ACP harness 更新；Qwen/ZCode 版本与调研基线不一致 | 文档误导 | 随重构统一更新，ZCode 版本在 P0-3 gate 后单独钉死 |

## 4. 目标模块化架构

### 4.1 分层

```text
packages/agent-runtime（共享协议与 ACP 编排）
  ├─ acp-transport.ts              [已有] JSON-RPC/NDJSON 子进程传输；补错误映射/SIGKILL/脱敏
  ├─ acp-protocol.ts               [已有] update/stopReason/permission 映射
  ├─ acp-model-catalog.ts          [新增] 模型 choice/catalog 类型、分组、选择、view 生成
  ├─ acp-harness-profile.ts        [新增] Harness 差异接口（纯数据 + 小 hook）
  ├─ acp-session-backend.ts        [新增] ACP 会话状态机（唯一实现）
  ├─ session-team-mcp-host.ts      [新增] SessionTeamToolBackend 接口 + loopback MCP host
  ├─ acp-runtime-sidecar.ts        [新增] RuntimeSidecarServer + SessionTeamMcpHost 组合
  ├─ runtime-env.ts                [新增] sidecar bin 公共 env 解析
  └─ testing/fake-acp-process.ts   [新增] 可配置 Fake ACP 子进程（经 subpath export）

packages/adapters/agent-{dsh,qwen-code,kimi,mcode}
  ├─ acp-profile.ts                [新增] 每家的模型编码、权限事件、resume/close、默认并发
  ├─ backend.ts / acp-backend.ts   [改薄] 仅构造共享 backend（保留旧类名）
  ├─ runtime-sidecar.ts            [改薄] 约 15–30 行，包 AcpRuntimeSidecar
  ├─ mcp-server.ts                 [兼容 re-export] 不再各自实现协议
  ├─ bin.ts                        [保留] 只读 env、构造 sidecar、启动
  └─ 专属策略（dsh 既有 mode / Qwen 旧 daemon / Kimi worker 官方 [tools] policy / MCode 待验证 policy）

apps/control-plane/src/agent-runtime
  ├─ sidecar-driver-base.ts        [新增] transport/client/health/createAdapter/diagnostics 骨架
  ├─ driver-registry.ts            [新增] driver 注册与 host-mediated Team 工具 kind 集合
  ├─ sidecar-runtime.ts            [新增] sidecar 运行形态判定，替代端口白名单
  └─ {dsh,qwen-code0,kimi,mcode}-driver.ts [改薄] 只写元数据、认证边界、扩展诊断

apps/companion
  ├─ runtime-worker-registry.mjs   [新增] 所有 runtime-worker 的单一事实源
  └─ sandbox-agent-image-build.mjs [保持通用 Dockerfile/verify 生成器]

apps/broker/src/model-proxy-writers
  ├─ types.ts / config-io.ts       [新增] route 类型、安全读写
  ├─ opencode.ts / qwen.ts / kimi.ts / mcode.ts / pi.ts / dsh.ts
  └─ agent-model-proxy-config.ts   [改薄] kind normalize + dispatch + 错误处理
```

### 4.2 共享 ACP 差异接口（建议实现形态）

原则：**共享“状态机与生命周期”，不强行合并“真实差异”。**

```ts
export interface AcpModelChoice {
  readonly providerId: string
  readonly modelId: string
  readonly variant?: string
  readonly name: string
  readonly value: string
}

export interface AcpModelCatalog {
  readonly choices: readonly AcpModelChoice[]
  readonly current?: AgentModelRef
}

export interface AcpHarnessProfile {
  readonly adapterId: string
  readonly displayName: string
  readonly defaultBinary: string
  readonly defaultArgs: readonly string[]
  readonly stopReasonLabel: string
  readonly defaults: {
    readonly controlTimeoutMs: number
    readonly maxConcurrentPrompts: number
  }
  readonly session: {
    readonly resumeMethod: 'session/resume' | 'session/load'
    readonly closeOnDispose: boolean
    readonly closeCatalogSession: boolean
    /**
     * 官方 ACP 明确提供且需要透传的 preset/mode 白名单。
     * 不填表示不支持 agentPreset：createSession 必须拒绝或忽略，绝不能写入虚假 view。
     * 该字段不是给 SHE 定义自造 minimal 用的。
     */
    readonly officialPresets?: readonly string[]
  }
  readonly models: {
    parseValue(value: string, group?: string): {
      readonly providerId: string
      readonly modelId: string
      readonly variant?: string
    } | undefined
    parseCatalog(
      response: Record<string, unknown> | undefined,
      configOptions: readonly unknown[],
    ): AcpModelCatalog
    initialModel?(catalog: AcpModelCatalog): AgentModelRef | undefined
    selectionRequest?(sessionId: string, choice: AcpModelChoice): {
      readonly method: string
      readonly params: unknown
    }
  }
  readonly permission: {
    buildEvent(input: {
      readonly interactionId: string
      readonly sessionId: string
      readonly options: readonly AcpPermissionOption[]
      readonly toolCall: Record<string, unknown> | undefined
      readonly params: Record<string, unknown>
    }): AgentEvent
  }
  readonly sensitiveEnvKeys?: readonly string[]
}
```

`AcpSessionBackend` 负责：

- transport 生命周期、`health`、`capabilities`；
- `sessions` / `RuntimeSessionStore` / restart resume；
- `createSession` / `getSession` / `resumeSession` / `disposeSession`；
- `prompt` 串行性与跨 Session `PromptConcurrencyLimiter`；
- `cancel` 幂等、`replyInteraction`；
- Team MCP token 生成→pending→绑定→resume 轮换→撤销；
- `session/update` 映射、tool name hint、usage、permission 反向请求；
- model catalog 缓存、listModels、prompt 级模型覆盖；
- 错误脱敏与 `SheError` 映射；
- 子进程退出处理（禁止 `releaseAll()`，禁止对死进程写 JSON-RPC）。

各 harness profile 只声明差异：

| Harness | resume | close on dispose | catalog 策略 | 默认并发 | 模型编码 | permission 事件 |
|---|---|---|---|---|---|---|
| dsh | `session/resume` | 是 | 临时 session + close | 1 | JSON 数组 / `provider/model` | 通用 `interaction-request` |
| qwen | `session/load` | 待确认 0.29.5 | 优先 live session，缓存；辅助 session 见 QW-1 | 2 | `model(provider)` / `provider/model` | Qwen `permission-request` + `inferQwenPermissionAction` |
| kimi | `session/resume` | 是 | 响应 `models.availableModels` fallback / `configOptions` | 2 | `m:` legacy / `#variant` / `provider/model` | 通用 `interaction-request` |
| mcode | `session/resume` | 是 | 同 Kimi + `custom_provider:` 前缀 | 2 | 同 Kimi | 通用 `interaction-request` |

关键约束：

1. `session/new` / `session/resume` 的 `mcpServers` 注入格式完全一致，由共享 backend 统一生成。
2. `closeOnDispose` 只决定是否发送 `session/close`；本地 session store 必须始终清理。
3. 仅透传官方声明存在的 preset/mode；未声明 `officialPresets` 的 profile 绝不把调用方 `agentPreset` 写入 `RuntimeSessionView`，也不构造官方不存在的 minimal 工具面。
4. `AcpSessionBackend` 不依赖任何一个 adapter 包；Qwen permission 差异通过 profile hook 注入。
5. `dsh` 的 `DshAcpModeBackend` 继续留在 dsh 线作为既有双实例路由器，不泛化为“所有 harness 都做 minimal”的模板。
6. **原味边界**：共享 backend 不构造或改写官方 system prompt、不裁剪/白名单官方工具、不替代官方压缩与上下文管理逻辑；只负责 ACP 协议翻译、Session 生命周期、权限映射、模型选择与 Team MCP 注入。
7. **官方配置透传**：`session/new` / `session/set_config_option` 返回的官方 modes、model catalog、thinking/effort 等 `configOptions` 按原值保存；SHE 只在已支持字段上做选择，不把未知官方配置改写成 SHE 语义。
8. **Worker no-subagent 策略不进入共享 backend**：由 recipe / 官方配置 writer / sandbox 角色策略层完成。Kimi 写官方 `[tools] disabled`；MCode 在验证后写 `agents.default.features.delegation: false`；不得通过替换 prompt、改造工具实现或隐藏非委派工具来模拟 minimal。

### 4.3 Sidecar Host 与 Session Team MCP

```ts
export interface SessionTeamToolBackend extends RuntimeBackend {
  setTeamMcpServerUrl(url: string | undefined): void
  hasTeamToolToken(token: string): boolean
  callTeamTool(
    token: string,
    toolName: string,
    input: Readonly<Record<string, unknown>>,
  ): Promise<unknown>
}
```

- `SessionTeamMcpHost`：
  - 启动 `127.0.0.1:0` 的共享 `TeamMcpServer`；
  - 默认 `allowQueryToken: false`、`requireAuthentication: true`；
  - `authenticate` 委托 `backend.hasTeamToolToken`；
  - `callTool` 委托 `backend.callTeamTool`；
  - 启动成功回调 `backend.setTeamMcpServerUrl(endpoint)`；
  - close 时停止 MCP listener。
- `AcpRuntimeSidecar<T extends SessionTeamToolBackend>`：
  - 组合 `RuntimeSidecarServer` + `SessionTeamMcpHost`；
  - 仅接收整体 `enableTeamTools`、`sidecarBearerToken`、`maxBodyBytes`、`toolRequestTimeoutMs`；
  - 不感知具体 harness。
- 兼容策略：
  - 保留 `KimiTeamMcpServer` / `McodeTeamMcpServer` / `DshTeamMcpServer` / `QwenTeamMcpServer` 导出，内部改为共享类的薄别名或 re-export；
  - Qwen daemon-http 兼容路径可选打开 `allowQueryToken: true + authToken`，ACP 路径不得打开。

### 4.4 Control-plane Sidecar Driver Base

`SidecarSandboxDriver` 统一：

- `transport()`：UDS / HTTP（`createStreamingUnixSocketFetch`）；
- `client()`：5s 控制超时；
- `health()`：健康 + 协议版本校验；
- `createAdapter()`：`RuntimeHttpAdapter` + `hostTools`；
- `diagnostics()`：按固定顺序输出公共 check：
  1. `credential`
  2. 可选 `model-proxy` / `profile-patch`
  3. `runtime`
  4. `models`
  5. `team-tools`
  6. `prompt-concurrency`
  7. 可选 `agent-preset`
- driver 只提供声明式 profile：
  - kind / displayName / endpoint 别名 / credentialRef / 认证目录与文案；
  - model-proxy check 的 id/文案；
  - `classify()` 的 managed/native 文案与 networkMode 集合；
  - `extraChecks()`（如 model-proxy 配置状态、后端实际模式）；
  - `infoExtras()`（modelProxyStatus、官方 modes/configOptions 摘要等真实值）。
- 公共能力数组统一为 `RUNTIME_SIDECAR_CAPABILITIES`；原 `KIMI_SIDECAR_CAPABILITIES` 等常量 re-export 保持兼容。
- `driver-registry.ts` 统一创建 driver 列表；`agent-runtime-manager.ts` 不再维护 `new XxxDriver()` 清单。
- `sidecar-runtime.ts` 统一判定 sidecar：
  - 推荐：`runtime?.mode === 'http' && (runtime.healthPath === '/v1/health' || runtime.transport === 'unix' || ...)`；
  - dsh 特例只需区分 `mode === 'command'` 的 legacy；
  - 删除 4100–4105 端口白名单。

### 4.5 Companion / 脚本声明式 Registry

新增 `apps/companion/runtime-worker-registry.mjs`，作为以下内容的单一事实源：

- runtime-worker 的 recipe 家族与 variant（dsh 保留 standard/minimal；Kimi 默认 no-subagent；MCode 的 no-subagent 变体待探针通过后再加入）；
- `runtimeDir`、`sidecarAsset`、`containerPort`、`workspace`、默认并发；
- 启动脚本生成参数（env 列表、官方模式参数）；
- `workerPolicy` 声明（如 `disableSubagents: true` 及对应 harness 官方配置机制），由配置层落地，不进入 ACP backend；
- `extraAssets`（如 dsh overlay）；
- runtime checks（`test -f` / `test -x`）；
- sidecar asset 构建入口（adapter package + bin + 输出文件名）；
- image / builder / expectedEnv / mockKind 等 manifest 与 E2E 所需字段。

示意：

```js
export const RUNTIME_WORKER_FAMILIES = {
  'kimi-acp-no-subagent': {
    adapterPackage: '@she/agent-kimi',
    sidecarAsset: 'kimi-acp-sidecar.mjs',
    sidecarDir: '/opt/she/kimi-acp',
    containerPort: 4104,
    envPrefix: 'SHE_KIMI',
    workspace: '/workspace',
    maxConcurrentPrompts: 2,
    launcher: 'she-kimi-sidecar-start',
    // 官方配置面落地：config.toml [tools] disabled = ["Agent", "AgentSwarm"]
    workerPolicy: { disableSubagents: true, mechanism: 'kimi-config-tools-disabled' },
  },
  // MCode: 默认 standard；仅当 features.delegation 探针通过且锁版本后，才增加
  // 'mcode-acp-no-subagent': { workerPolicy: { disableSubagents: true, mechanism: 'mcode-delegation-false' } }
}
```

消费方全部改为 import：

- `apps/companion/sandbox-agent-image-build.mjs`（生成 Dockerfile / support files / smoke checks）；
- `scripts/build-runtime-worker-image.mjs`（asset 构建脚本映射）；
- `scripts/runtime-image-manifest.mjs`（镜像与 expectedEnv）；
- `scripts/e2e-runtime-sidecars.mjs`（image / port / command / sidecar path / mockKind / 探针开关）；
- 新增/统一的 `scripts/build-runtime-assets.mjs`（遍历 registry 调用 esbuild）；
- `scripts/build-*-worker-image.sh` 可保留为薄 wrapper 调统一入口，避免破坏现有命令。

同时做两项小去重：

1. `sandbox-agent-recipes.mjs` 中 dsh / Kimi 的成对 recipe 用 factory 生成，避免文案/版本/allowScripts 漂移；
2. 容器安装脚本与镜像安装脚本共享 npm 参数/engine-strict/allow-scripts 片段生成器，仅 prefix/HOME 不同。

### 4.6 Broker model-proxy writers 拆分

拆为：

```text
apps/broker/src/model-proxy-writers/
  types.ts          # ResolvedAgentModelRoute、WriterContext、AgentConfigWriter
  config-io.ts      # readConfigText / writeConfigText / readJson / writeJson / 安全文件校验
  opencode-jsonc.ts # JSONC parser + merge（纯格式逻辑）
  qwen.ts
  kimi-toml.ts
  mcode-yaml.ts
  pi.ts
  dsh-yaml.ts
  index.ts          # kind -> writer 映射
apps/broker/src/agent-model-proxy-config.ts  # 仅保留 normalize + route resolve + dispatch
```

要求：

- writer 输入统一为 `{ homeRoot, routes, defaultRoute?, ... }`，不再只传 `endpoint + firstRoute.models`；
- 每个 writer 自己负责“保留用户字段 / 清理旧 SHE 管理字段 / 幂等写入 / 非 secret 断言”；
- 不支持多路由的格式必须明确返回 `preserved` 或错误，禁止静默截断；
- 保持 `configureAgentForModelProxy()` 导出与现有单路由行为兼容；
- 单测按 writer 拆到独立 spec，现有 integration spec 保留为回归；
- **Kimi worker policy**：`kimi-toml` 增加官方 `[tools].disabled` 幂等合并；保留用户已有 `[tools]` 字段，不重复建表，不在无策略请求时改动用户配置；
- **MCode worker policy**：`mcode-yaml` 预留 `agents.default.features.delegation` 合并能力，但默认不启用；仅当真实 ACP 探针通过且 recipe 显式选择 `mcode-acp-no-subagent` 时写入，并做版本锁与契约测试；
- 配置 writer 应能区分“provider 配置”和“worker policy 配置”，避免把策略耦合进 model-proxy 路由逻辑。

### 4.7 测试脚手架

- 在 `packages/agent-runtime` 提供 `@she/agent-runtime/testing` subpath，导出可配置 `FakeAcpProcess` 与断言 helper：
  - `initialize`、`session/new|resume|load|close`、`session/set_config_option`、`session/prompt`、`session/cancel`、`session/request_permission`；
  - 可配置 hold prompts、并发观测、模型响应、permission 开关；
  - helper：提取 session MCP bearer token、断言 resume token 轮换、断言同 session conflict、断言终态事件。
- 每 adapter 保留 harness 特有测试（模型值解析、permission 事件形状、dsh 既有 mode 路由、官方 configOptions/modes 透传）。
- 新增 `acp-backend-contract.spec.ts`，对通用 `AcpSessionBackend` 用测试 profile 覆盖：
  - create/get/resume/dispose；
  - prompt 流/取消/终态不覆盖；
  - permission 往返；
  - 并发上限；
  - Team token 绑定/轮换/撤销/错误码；
  - child exit 清理；
  - configOptions 与 model selection。

## 5. 文件级重组清单

### 5.1 `packages/agent-runtime`

| 文件 | 动作 | 说明 |
|---|---|---|
| `src/acp-session-backend.ts` | 新增 | 共享 ACP 状态机；唯一实现 prompt/queue/session/permission/token 逻辑 |
| `src/acp-harness-profile.ts` | 新增 | Harness 差异接口、通用 permission event builder |
| `src/acp-model-catalog.ts` | 新增 | choice/catalog/parse helper/group views/select |
| `src/session-team-mcp-host.ts` | 新增 | `SessionTeamToolBackend`、`SessionTeamMcpHost`、共享 MCP 包装 |
| `src/acp-runtime-sidecar.ts` | 新增 | runtime sidecar + MCP host 组合 |
| `src/runtime-env.ts` | 新增 | 公共 env 解析（int/bool/pathList） |
| `src/acp-transport.ts` | 小改 | JSON-RPC 错误映射、SIGKILL 兜底、敏感值扩展 |
| `src/event-queue.ts` | 协调改 | 修正 `releaseAll` 语义（若优化线占用该文件，先加测试后小 PR 合入） |
| `src/index.ts` | 改 | 导出新模块；不删除旧导出 |
| `src/testing/fake-acp-process.ts` | 新增 | 测试 fixture；`package.json` 增 `./testing` export |

### 5.2 Adapters

| 当前文件 | 目标 |
|---|---|
| `agent-kimi/src/backend.ts` 805 行 | 改为 `KimiAcpBackend extends AcpSessionBackend`，约 20–40 行；新增 `acp-profile.ts` 约 80–120 行 |
| `agent-mcode/src/backend.ts` 805 行 | 同上；profile 只保留 MCode 模型/provider 差异 |
| `agent-dsh/src/backend.ts` 665 行 | 改为薄包装；`dshAcpArgs` / `DshAcpModeBackend` 保留；profile 放模型解析与 launch 差异 |
| `agent-qwen-code/src/acp-backend.ts` 673 行 | 改为薄包装 + `qwen-acp-profile.ts`（`session/load`、Qwen permission、模型解析） |
| `agent-qwen-code/src/backend.ts` 733 行 | 重命名/标注为 legacy daemon backend；冻结功能，复用共享纯 helper |
| 四个 `runtime-sidecar.ts` | 改为 `AcpRuntimeSidecar` 薄包装；dsh 保留双后端组装；Qwen daemon sidecar 保持兼容但显式字段 |
| 四个 `mcp-server.ts` | 改为共享类 re-export / 3 行兼容别名 |
| 四个 `bin.ts` | 使用 `runtime-env.ts`，只保留 harness 专属 env；删除 `SHE_KIMI_AGENT_PRESET` 与 minimal profile 安装 |
| `agent-kimi/src/minimal-profile.ts`、`kimi-acp-minimal` recipe/launcher/image 脚本 | 删除；替换为 `kimi-acp-no-subagent` recipe + 官方 `config.toml [tools] disabled` 策略（不写 agent.md） |
| Kimi/MCode worker policy config | Kimi 在 broker/sidecar config writer 中合并官方 `[tools]`；MCode 预留 `agents.default.features.delegation` 但探针通过前不启用 |

目标指标：

- 每个 adapter 的 backend 包装 ≤ 60 行，profile ≤ 150 行；
- 新 ACP harness 核心增量 ≤ 150 行 profile + 配置/测试；
- 不再出现第二份 `session/prompt` 状态机。

### 5.3 Control-plane / Companion / Broker

| 当前 | 目标 |
|---|---|
| `agent-runtime-manager.ts` 内 driver 数组与端口判定 | 改为 import `createSandboxRuntimeDrivers()` + `isSidecarRuntime()` |
| `agent-runtime/*-driver.ts` 4 份 | 继承 `SidecarSandboxDriver`，只保留 profile |
| `agent-capability-profile.ts` `if kind` 与端口列表 | 改为 `HOST_MEDIATED_TEAM_TOOL_KINDS` + `isSidecarRuntime()` |
| Kimi minimal 相关文档/notices/镜像入口 | 同步删除；改为 `kimi-acp-no-subagent` 文档、镜像入口与诊断；MCode standard 保持，no-subagent 标注待验证 |
| `sandbox-agent-image-build.mjs` if-chain | 改为 import `runtime-worker-registry.mjs` |
| `sandbox-agent-recipes.mjs` 成对 recipe | factory 生成；版本/allowScripts 单点维护 |
| `scripts/build-*-runtime-asset.sh` 等 | 统一 asset builder；保留薄 wrapper |
| `runtime-image-manifest.mjs` / `e2e-runtime-sidecars.mjs` | import registry，删除手工 list 与嵌套 ternary |
| `agent-model-proxy-config.ts` 1020 行 | 拆分后 dispatcher < 200 行，每个 writer 单文件 < 300 行 |

## 6. Qwen Code 0 专题评估

### 6.1 当前真实状态

| 路径 | 状态 | 说明 |
|---|---|---|
| `qwen --acp` + `QwenCode0AcpRuntimeSidecar` | 生产默认 | 长驻 ACP、session new/load、session-scoped Team MCP、cancel、restart resume、模型发现/切换、跨 Session 并发（默认 2） |
| `qwen serve` + `QwenCode0DaemonBackend` | 兼容逃生口，已标记 deprecated | 串行；workspace 级静态 MCP token；`SHE_QWEN_CODE0_BACKEND=daemon-http` 才启用 |
| `qwen` command recipe + `QwenCodeAgentAdapter` | 更旧兼容 | headless stream-json；不是本轮 ACP 主线 |

因此，Qwen Code 0 **已经不只是“简单测试可用”**：它有完整的 ACP sidecar 与 Docker E2E 记录。真正的问题是它与 dsh/Kimi/MCode 一样复制了整套 ACP 状态机，且旧 daemon backend 还额外保留了一份长期漂移风险。

### 6.2 是否需要优化

**需要，且应纳入同一轮共享重构。** 具体：

1. **ACP backend 迁移到 `AcpSessionBackend`**：
   - profile 保留：`--acp`、`session/load`、Qwen permission event、`model(provider)` 解析、默认并发 2。
   - 删除 673 行复制状态机。
2. **修复 QW-1/QW-3/QW-4**：
   - 实测 Qwen 0.29.5 是否支持 `session/close`；支持则开启并清理辅助模型目录 session；不支持则明确生命周期口径并只缓存一个；
   - 统一模型 catalog 更新/回退策略；
   - createSession 选模型失败时 best-effort 关闭新建 session。
3. **收紧 ACP MCP 鉴权**：
   - ACP 路径关闭 `allowQueryToken`；只保留 daemon-http 兼容路径的 query token。
4. **修复结构性问题**：
   - `QwenCode0AcpRuntimeSidecar` 不再通过 `this.backend['options']` 读私有字段；
   - daemon backend 复用共享 `objectValue/stringValue/numberValue/acpPermissionOptions/acpPermissionOptionForAnswer/sameModel` 等纯 helper，减少重复。
5. **Driver 对齐**：
   - 纳入 `SidecarSandboxDriver`；补 `model-proxy` 检查；`credentialRef` 与认证检查覆盖 `.qwen` / `.config/qwen`；info 显示真实 backend（acp/daemon-http）。
6. **版本与文档清理**：
   - 统一 `qwen-code-0` recipe（0.29.5）、旧 `qwen` command recipe（0.29.1）和文档中的版本口径，明确两者定位。

### 6.3 `daemon-http` 处理策略

- 不在本轮为 daemon-http 增加新能力。
- 保留 `backend-policy.ts` 的 deprecated 告警与现有退场条件：
  1. 连续两个 dev 周期无依赖；
  2. 测试环境不再出现 `qwen_code0_backend_deprecated`；
  3. ACP Docker smoke / cancel / restart / 双 Session 并发持续通过；
  4. 提前一个发布周期在 CHANGELOG 标记 breaking change。
- 条件满足后删除 `daemon-http` backend 及其 query token 兼容逻辑；在此之前只做共享 helper 复用，不继续复制新逻辑。

## 7. 实施顺序（R0–R5）

> 当前 worktree 有未提交改动，先由 kimi/mcode 线提交/整理首版基线，再按以下顺序做；每步保持测试全绿。

### R0：基线冻结、范围收敛与低风险缺陷修复

- [ ] 将当前 Kimi/MCode 首版改动整理为独立 commit（含文档），作为回归基线。
- [ ] 按“官方原味优先 + Worker 自完成”决策：
  - 删除 Kimi SHE 自造 minimal profile、`kimi-acp-minimal` recipe/launcher/image/诊断口径与对应测试；
  - 新增 `kimi-acp-no-subagent` 作为默认 Kimi worker recipe，通过官方 `config.toml [tools] disabled = ["Agent", "AgentSwarm"]` 落地；
  - MCode 保持官方 standard，先准备 `features.delegation` 探针，不提前加入默认 recipe。
- [ ] 新增共享 `FakeAcpProcess` 与 ACP contract test 骨架。
- [ ] 修复 SH-1、SH-2、SH-3、SH-4、KM-1（先补失败测试，再修）。
- [ ] 暂时保留现有类名、导出、HTTP 协议与测试断言。
- **退出条件**：现有 925 测试 + 新增缺陷回归测试通过。

### R1：共享 ACP Session Backend（P0）

- [ ] 新增 `acp-model-catalog.ts`、`acp-harness-profile.ts`、`acp-session-backend.ts`。
- [ ] 先迁 Kimi/MCode（两者差异最小），保留 `KimiAcpBackend` / `McodeAcpBackend` 类名与选项。
- [ ] 再迁 dsh / Qwen ACP，保留 `DshAcpModeBackend`、Qwen `session/load`、Qwen permission event。
- [ ] 确认 `dsh` 的 `DshAcpModeBackend` 仍能组合两个新 backend。
- **退出条件**：四个 backend 均委托共享状态机；Kimi/MCode backend ≤ 60 行包装；所有 ACP 单测语义不变。

### R2：共享 Sidecar Host + Session Team MCP（P0）

- [ ] 新增 `session-team-mcp-host.ts`、`acp-runtime-sidecar.ts`。
- [ ] 迁移 Kimi/MCode/dsh/Qwen ACP sidecar。
- [ ] 保留旧 MCP 类导出为兼容别名；ACP 默认禁止 query token。
- [ ] Qwen daemon sidecar 保持旧行为但显式化 `teamToolsEnabled`。
- **退出条件**：adapter `runtime-sidecar.ts` ≤ 30 行；MCP 鉴权/token 轮换测试集中到共享模块。

### R3：Control-plane Driver Base + Registry（P1）

- [ ] 新增 `sidecar-driver-base.ts`、`driver-registry.ts`、`sidecar-runtime.ts`。
- [ ] Kimi/MCode/Qwen/dsh 改薄；补 Qwen `model-proxy` check；修正 Kimi/MCode 诊断：展示官方 modes、真实 worker subagent policy，不再展示 fake `standard,minimal`。
- [ ] `agent-runtime-manager.ts` 与 `agent-capability-profile.ts` 删除端口/kind 白名单。
- [ ] 保留所有既有 check id、字段与排序口径。
- **退出条件**：driver 只剩元数据与扩展 hook；manager/capability 无端口魔法数。

### R4：Companion / 脚本 / Broker 结构清理（P1）

- [ ] 新增 `runtime-worker-registry.mjs`，迁移 image builder、manifest、E2E、asset builder。
- [ ] recipe 成对定义用 factory；install script 片段去重；Kimi recipe 改为 `kimi-acp-no-subagent`。
- [ ] 拆分 broker writer 为独立模块；补多路由测试；修复 KM-4 / KM-5。
- [ ] Kimi config writer 增加幂等 `[tools].disabled` 合并（KM-7），保留用户配置且不产生重复 TOML 表。
- [ ] MCode config writer 预留 `agents.default.features.delegation` 合并入口，但默认不启用（KM-6）。
- [ ] 保持 `pnpm kimi:worker-image` 等命令与导出兼容。
- **退出条件**：新增 recipe 不再修改 Dockerfile if-chain / E2E 嵌套 ternary / manifest 手工列表；model-proxy-config.ts 单文件 < 200 行。

### R5：E2E、功能对齐与 ZCode 前置 gate（P1）

- [ ] 在有 Docker 的环境构建并验证：Kimi `kimi-acp-no-subagent`、MCode standard、Qwen、dsh。
- [ ] Kimi no-subagent E2E 抓取真实 tool schema：确认仅 `Agent` / `AgentSwarm` 消失，其它官方工具、`mcp__she_team__*`、compaction、permission modes 保留；验证 Project 级 `agent.md` 不能绕过官方 `[tools].disabled`。
- [ ] MCode 真实 `mcode acp` 探针：写 `agents.default.features.delegation: false`，抓 tool schema 确认 `task`/delegation 消失，并验证 PTC、Team MCP、model catalog、compaction、restart resume 正常；通过后才提供 `mcode-acp-no-subagent` 并锁版本。
- [ ] 为 MCode 实现 PTC/`tool_search` mock，打开 Team MCP 与并发探针（KM-3）。
- [ ] 增加 model-proxy 多路由 E2E/单测；确认 Kimi/MCode 生成配置可启动。
- [ ] 验证官方 harness 原味行为：Kimi/MCode 的 tools（除 Kimi 两个 subagent 派发工具外）、system prompt、compaction、permission/modes 与官方 CLI/ACP 默认一致，没有 SHE 侧改写。
- [ ] 核验 Kimi/MCode `initialize` / `session/new` 返回的官方 modes/configOptions 能被正确透传或至少不被错误覆盖。
- [ ] 以上完成后才进入 ZCode 专项（runtime 分发 + `zcode-acp-server` 供应链 + host model-proxy gate）。

### PR / 提交切分建议

1. `test: add shared ACP fake process and contract fixtures`
2. `fix: harden ACP error mapping, exit cleanup and official-preset validation`
3. `refactor(agent-runtime): extract shared ACP session backend`
4. `refactor(adapters): migrate dsh/qwen/kimi/mcode ACP backends`
5. `refactor(runtime): share sidecar host and session Team MCP`
6. `refactor(control-plane): share sidecar driver base and registry`
7. `refactor(companion): declarative runtime worker registry`
8. `refactor(broker): split model-proxy writers and support routes`
9. `test(e2e): verify kimi no-subagent schema, mcode delegation probe and Docker parity`
10. `docs: update recipes, image build and notices`

冲突提示：`agent-runtime-manager.ts`、`agent-capability-profile.ts`、`event-queue.ts` 等共享文件可能与代码优化线重叠。新增文件优先；对共享文件的改动保持“小接线 PR”，在优化线冻结后 rebase 合入。

## 8. 验收指标与 Definition of Done

| 指标 | 目标 |
|---|---|
| Kimi/MCode backend 行数 | 从各 805 行收敛到包装 ≤60 行 + profile ≤150 行 |
| 新增 ACP harness 核心代码 | ≤150 行 profile/元数据；不复制 session/prompt/cancel/Team MCP 状态机 |
| Sidecar 包装 | 每个 adapter ≤30 行；共享 host 唯一实现 |
| MCP 包装 | 共享 `SessionTeamMcpServer`；ACP 不允许 query token |
| Driver | 共享 base；check id/字段保持兼容；无端口白名单 |
| Companion/脚本 | 单一 registry 驱动 image build / manifest / E2E / asset build |
| Broker | dispatcher <200 行；每 writer <300 行；多路由不静默丢失 |
| 测试 | 现有测试全绿 + shared ACP contract + 每 harness 语义回归 + 多路由/退出清理/官方模式真实性回归 + Kimi `[tools]` 合并回归 |
| Docker E2E | Kimi `kimi-acp-no-subagent`、MCode、Qwen、dsh 全部 health/create/prompt/team/cancel/restart/resume；MCode 打开 team/concurrency 探针 |
| Worker no-subagent | Kimi 默认 `[tools] disabled=["Agent","AgentSwarm"]` 经真实 ACP 验证，仅移除两个派发工具；MCode `features.delegation:false` 经探针验证后才可声明 |
| 官方原味 | 不新增 SHE 自造 minimal / system prompt / 工具白名单；Kimi/MCode 保持官方工具面、压缩与模式；仅用官方配置关闭委派，并透传官方明确能力 |
| 安全 | Team token/provider 敏感值不进日志；真实密钥不落 sandbox 配置；ACP 不用 query token |

每增加一个新 ACP harness，code review 必须检查：

- [ ] 是否只新增 profile/recipe/driver 元数据，而没有复制 `session/prompt`、permission、token、EventQueue 状态机；
- [ ] 是否复用了 `AcpProcessTransport`、`AcpSessionBackend`、`AcpRuntimeSidecar`、`SessionTeamMcpHost`；
- [ ] 是否复用了 `SidecarSandboxDriver` 与 driver registry；
- [ ] 镜像/E2E/manifest 是否通过 registry 自动接入；
- [ ] 模型 catalog / permission / resume / close 差异是否全部收敛在 profile；
- [ ] 是否按真实 E2E 结果声明并发、官方 modes/configOptions、model-proxy 与 worker subagent policy 能力；不声明 SHE 自造 minimal。

## 9. 待确认决策与风险

1. **Worker no-subagent 总原则已决策**：
   - dsh 继续使用既有 minimal 路线；
   - Kimi 默认 recipe 定为 `kimi-acp-no-subagent`，用官方 `config.toml [tools] disabled=["Agent","AgentSwarm"]` 实现，不再做 SHE 自造 `agent.md` minimal；
   - MCode 先做真实 ACP 探针；`agents.default.features.delegation: false` 通过验证并锁版本后才提供 `mcode-acp-no-subagent`，否则保持官方 standard；
   - Qwen/ZCode 不提前实现，官方未来若提供正式 minimal/preset 接口再评估透传。
2. **Kimi recipe 形态**：
   - 若 SHE 只有一条 Kimi worker recipe，直接以 `kimi-acp-no-subagent` 为默认交付；是否额外保留 `kimi-acp-standard` 作为对比/非 worker 角色按后续需求决定，但 recipe 名称必须自解释，不能把 no-subagent 藏在 `kimi-acp` 名字里。
3. **MCode `features.delegation` 文档风险**：
   - 该字段在 0.8.8 运行时代码与内部 baseline 中存在，但公开 README 未承诺；若上游变更，配置契约测试必须 fail closed，并在升级前重新探针。
4. **官方 modes / configOptions 透传范围**：
   - 当前 SHE 只消费 model / permission 两类配置；Kimi/MCode 的官方 mode、thinking/effort 等 configOptions 是否需要在 PWA 暴露，作为后续独立需求，不阻塞 sidecar/bridge 收敛。
5. **model-proxy 多路由优先级**：建议本轮至少做到“不静默丢弃”；完整多路由写入按 actual harness 支持逐个验证。
6. **Qwen 0.29.5 `session/close` 支持情况**：需实测后确定 profile 的 `closeOnDispose` / `closeCatalogSession`。
7. **Qwen daemon-http 退场时间**：沿用已记录的四条移除条件，本轮只冻结不删除。
8. **ZCode**：共享底座与 R5 通过前不启动；若启动，需先明确官方 runtime 获取/分发、第三方 bridge 供应链、host model-proxy 边界与固定版本。
9. **不触碰的边界**：不改 `she-agent-runtime.v1` 协议；不把配置格式强行抽象成统一引擎；不把 harness 差异塞进巨型 config flag。

## 10. 给 kimi/mcode 线的执行清单

- [ ] 阅读本文件、`20261217-审核-新Harness适配复用与模块化规划.md` 与现有实施记录。
- [ ] 先在原 worktree 整理并提交首版 Kimi/MCode 基线，确保可回滚。
- [ ] 按 R0 补共享 Fake ACP fixture 与缺陷回归测试，修复 SH-1…SH-4、KM-1；删除 Kimi SHE 自造 minimal profile / `kimi-acp-minimal` recipe/launcher/image/诊断口径，改为 `kimi-acp-no-subagent` + 官方 `[tools]` 策略。
- [ ] 按 R1 抽出 `AcpSessionBackend`，先迁 Kimi/MCode，再迁 dsh/Qwen ACP（worker no-subagent 策略不进入共享 ACP 状态机）。
- [ ] 按 R2 抽出 `AcpRuntimeSidecar` + `SessionTeamMcpHost`，删除重复 MCP/sidecar 实现。
- [ ] 按 R3 抽出 `SidecarSandboxDriver` + registry，迁移四个 driver 与 manager/capability 接线。
- [ ] 按 R4 建 `runtime-worker-registry.mjs`，拆分 broker model-proxy writers，修多路由与硬编码模型元数据；Kimi config writer 合并官方 `[tools].disabled`；MCode 预留 `features.delegation` 但不默认启用。
- [ ] 按 R5 在 Docker 主机跑通 Kimi `kimi-acp-no-subagent` / MCode / Qwen / dsh 全 E2E；补 MCode PTC Team MCP/并发探针与 `features.delegation:false` 真实 ACP 探针；核验官方 harness 原味工具面（除 Kimi 两个 subagent 工具外）与模式未被 SHE 改写。
- [ ] 更新 `AGENT-RUNTIME-RECIPES.md`、`AGENT-IMAGE-BUILD.md`、`SANDBOX-AGENT-CONFIG.md`、`THIRD_PARTY_NOTICES.md` 与相关实施记录。
- [ ] 回归 `pnpm build`、`pnpm typecheck`、全量 vitest、`pnpm notices:check`、`pnpm security:check` 与 Docker E2E 后再进入 dev 发布。
