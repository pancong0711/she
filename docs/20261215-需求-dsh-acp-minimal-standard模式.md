# 需求讨论稿：dsh-acp 的 minimal / standard 模式配置

> 日期：2026-12-15
> 状态：历史讨论稿（已由 Slice 1–4 实施）
> 最终实现与验收记录见 `docs/20261216-设计-acp-minimal-profile.md`。
> 实际落地采用“`acp` profile + `--patch` overlay + sidecar 双后端按 Session 路由”，
> 不依赖 DSH 上游 preset registry；逐消息临时切换不在范围内，模式在 Session 创建时固定。
> 范围：SHE `dsh-acp` runtime、PWA、gateway connector、agent adapter / runtime sidecar / bridge
> 关联：
> - `docs/AGENT-RUNTIME-RECIPES.md`
> - `docs/SANDBOX-AGENT-CONFIG.md`
> - `docs/20261215-任务-dsh-0.3.0升级与dsh-web下线.md`
> - `docs/20261215-协同检查-feishu4dsh-dsh-0.3.0升级.md`

## 0. 术语与背景对齐

### 0.1 preset 和 mode 是什么关系

- DSH 内部没有独立于 preset 的第二套“mode”机制。**真正存在的是 Agent Preset**：`@deepseek-ai/dsh-agent-preset` 声明 `id: minimal` / `id: standard` 等组合；`@deepseek-ai/dsh-agent-preset-registry` 负责选择、挂载和记录。
- 用户界面或聊天命令里说的“模式”，本质就是“选择哪个 Agent Preset”。本文后文提到的 `/mode` 只是面向前端的命令名，底层仍然是 agent preset。
- preset 决定模型可见的工具、system prompt、skills 等组合，不决定 provider/model；模型仍由 `/model` 管理。

### 0.2 DSH 自带 web/desktop 与 SHE dsh-acp 的区别

| 维度 | DSH 自带 web / desktop | SHE dsh-acp |
|---|---|---|
| profile 组合 | `dsh-base` + `dsh-web-app`（desktop 再加桌面壳） | `dsh-base` + `dsh-acp-app` |
| 是否启用 preset registry | 是，`dsh-web-app` 启用并默认 `standard` | 否，`dsh-base` 中该 row 默认 disabled，ACP 未启用 |
| 是否声明 minimal/standard | 是，`dsh-web-app` 自带声明 | 否 |
| 创建 Agent 时是否挂载 preset | 是，web 的 `composeAgent` 会按选择/记录调用 `agentPresets.mount()` | 否，`dsh-acp` 只传 `meta.cwd`，setup 仅安装 model selection 和 MCP |
| 会话内能否切换 preset | 是（首轮前可切换，首轮后锁定） | 当前无此能力 |
| 当前默认组合 | `standard` | host-plane（无 preset） |

### 0.3 为什么当前 PWA 通过 dsh-acp 发消息不是 minimal

链路是：

```text
PWA Chat
  -> control-plane AgentSession
  -> SHE runtime protocol（当前只有 model，没有 agentPreset）
  -> DSH ACP sidecar / DshAcpBackend
  -> ACP session/new（当前没有 preset 参数）
  -> @deepseek-ai/dsh-acp newSession()
  -> ctx.agents.create({ meta: { cwd } })  // 不 mount preset
  -> 使用 dsh-base host-plane 工具集
```

因此这不是单纯 PWA 没加下拉框的问题，而是 **SHE 协议、sidecar、DSH ACP 实现三层都缺 preset 通道**。要让 dsh-acp 使用 minimal，至少需要：

1. ACP profile 启用 preset registry 并加载 minimal/standard 声明，同时关闭 host-plane 模型面以避免重复注册；
2. `@deepseek-ai/dsh-acp` 在新建和 resume 时把 preset 挂载到 Agent setup，并记录/读取 session preset；
3. SHE 侧协议与 sidecar 传递 `agentPreset`，PWA / gateway command 能把选择送进去并展示当前值与锁定状态。

其中第 2 点是关键：仅靠创建后调用 `agentPresets.select()` 不能正确恢复已经运行过 turn 的历史会话，因为 DSH 对已开始会话会返回 `agent-preset/locked`；正确做法是在 `ctx.agents.create/resume` 的 setup 阶段完成 `agentPresets.mount()`。

## 1. 现状确认

### 1.1 结论

**当前 `dsh-acp` 默认不是 `minimal`，也不是 `standard`。它目前是“无 agent preset 的 host-plane 组合”。**

依据（`@deepseek-ai/dsh@0.3.0-rc.2`）：

- ACP profile 由 `dsh-base` + `dsh-acp-app` 组成；
- `dsh-base` 中 `agent-preset-registry` 默认是 `disabled: true`，ACP profile 没有重新启用它，也没有声明 `preset-minimal` / `preset-standard`；
- `@deepseek-ai/dsh-acp` 的 `newSession()` 明确注释 “No preset composition: the ACP bundle keeps the model-facing rows in the host plane”；
- `AcpSession.create()` 只调用 `ctx.agents.create({ meta: { cwd }, agentOptions, setup })`，`setup` 里只有 `installModelSelection()` 和 MCP server 挂载，没有 `agentPresets.mount()`；
- ACP `session/new` 也没有 preset 参数，ACP `configOptions` 目前只有 `model` 和 `reasoning_effort`。

因此，当前 ACP 会话实际运行的是 `dsh-base` 的 host-plane 模型面（工具集偏大、接近 standard 但不是 standard preset），既没有 minimal 的“仅 persona + 限制版 tool-fs + compaction + persistent shell”组合，也没有记录 `agentPreset`，更没有 preset 选择/锁定语义。

### 1.2 当前 SHE 配置链路

- PWA：只支持 Agent/Session 的模型选择，没有 mode/preset 选择。
- Agent 注册信息：metadata 只有 model 等字段，没有 `agentPreset`。
- Gateway 命令：已有 `/model`、`/agent`、`/session`，没有 `/mode` 或 `/preset`。
- SHE runtime protocol：`AgentSessionSpec`、`RuntimeSessionCreateRequest`、`RuntimeSessionView` 只有 `model`，没有 `agentPreset`。
- `dsh-acp` sidecar / `DshAcpBackend`：只传 model 和 mcpServers，不传 preset。
- `dsh-acp` profile：没有启用 preset registry，也没有 preset 声明。

### 1.3 DSH preset 的关键约束

- `minimal` / `standard` 是 Agent 组合，不是模型选择；它决定模型可见的工具、system prompt 段、skills 等，和 provider/model 相互独立。
- preset 属于 Session 级状态：
  - 新建时可以选择并写入 session log（`agent-preset/selected`）；
  - resume 时 DSH 会按 session 记录的 preset 恢复；
  - session 一旦开始过 turn，preset 会被锁定（`agent-preset/locked`），不能再在同一个 session 内切换；
  - 切换 preset 会改变 system prompt / tool schema，破坏 KV cache 前缀；
  - subagent 应继承父 Agent 的 preset。
- DSH 0.3.0 自带 5 个 preset 声明：`standard`、`chat`、`ptc`、`minimal`、`cordis`（Web 默认是 `standard`）。`@deepseek-ai/dsh-sdk-preset` 是一个可复用的 bundle 范例：它关闭 host-plane 模型面、启用 preset registry 并加载这些声明。
- `@deepseek-ai/dsh-acp` 目前没有把 preset 接入 ACP 生命周期，这是本次需求的前置技术缺口。

## 2. 目标

### 2.1 产品目标

- 新建 `dsh-acp` session 默认使用 **`minimal`**。
- 支持在 `minimal` 与 `standard` 之间选择；设计上允许以后扩展 chat/ptc/cordis，不把协议写死为二选一。
- 设置入口覆盖：
  1. PWA 页面；
  2. gateway connector（飞书/DingTalk 等）；
  3. agent adapter / runtime sidecar / bridge（负责传递、校验和执行）；
  4. `/` 命令（在聊天/Connector 会话中查看和调整）。
- 配置与生效规则清晰：新会话可设置，已开始会话不会被静默改 mode，resume 保持原 mode。

### 2.2 非目标

- 不通过 preset 改变 model/provider；模型仍由现有 `/model` 与 Model Access 管理。
- 不改造 OpenCode / Qwen / Qoder 等其他 runtime。
- 不在这一需求中重新引入 dsh-web。
- 暂不处理 feishu4dsh 作为 DSH 插件的 preset 逻辑（只处理其作为 SHE connector 的命令透传/渲染）。

## 3. 配置层级与优先级建议

对新建 Session，建议优先级从高到低：

| 优先级 | 来源 | 说明 |
|---|---|---|
| 1 | Session 显式指定 | PWA 新建会话时选择的 mode；API 显式传入 `agentPreset` |
| 2 | 会话当前显式选择 | `/mode minimal|standard` 在当前会话未开始时生效 |
| 3 | Connector 默认 | gateway connector 配置的 `defaultAgentPreset`，只影响该 connector 新建的会话 |
| 4 | Agent 默认 | PWA Agent 详情中配置的 `agentPreset` |
| 5 | 系统默认 | `minimal` |

对已有 Session：

- session log / DSH projection 中记录的 preset 是唯一事实源；
- resume 必须按记录的 preset 恢复，不能被新的默认值覆盖；
- 若 session 已开始过 turn：
  - 不允许原地切换；
  - `/mode` 只能报告当前模式与 locked 状态，并提示新建会话；
  - 可另行决定是否提供“切换并新建会话”的快捷语义。

需要确认：Connector 默认和 Agent 默认谁优先。上面暂按“Connector 更靠近具体入口，优先于 Agent 默认”设计；如果产品希望 Agent 是唯一事实源，可把两者对调。

### 3.1 历史无 preset 会话

当前已有 dsh-acp 会话在 DSH 日志中没有 `agentPreset` 记录。启用 preset 后有两种策略：

- **保守策略（建议）**：已有会话继续按“无 preset / host-plane”恢复，不做中途切换；只有新会话走 minimal 默认；提供用户主动迁移到新会话的方式。
- **统一策略**：在 resume 时把无 preset 的历史会话绑定到默认 minimal，并在下一次 turn 前写入记录。此策略会改变历史会话工具集与 prompt，可能破坏 KV cache/行为一致性。

## 4. 技术方案影响面

### 4.1 DSH ACP 层（前置缺口）

优先方案是让 `@deepseek-ai/dsh-acp` 支持 preset（上游修改或 SHE 维护的受控 patch/插件）：

- ACP profile 启用 `agent-preset-registry`，加载 `minimal` / `standard` 声明；
- ACP `session/new` 支持传入 preset（例如 ACP `_meta` 中的 `she.agentPreset`，或扩展配置项）；
- `AcpSession.create()`：
  - 将 preset 写入 `meta.agentPreset`；
  - 在 `composeAgent` / setup 中调用 `agentPresets.mount(agentCtx, preset)`；
- `AcpSession.resume()`：
  - 从 session 记录的 preset 或 projection 读取，并在 setup 中挂载；
- ACP `configOptions` 增加 `agent_preset` 选项（category 可用 `mode` 或 `_she_preset`），支持 `session/set_config_option` 在首轮前切换；
- 将 `agent-preset/locked` 映射为可识别的 ACP 错误，供 SHE 转成明确的用户提示；
- 若 ACP profile 沿用 presets，需关闭 host-plane 模型面，避免同一工具在 Host 和 preset 中各注册一次；可参考 `@deepseek-ai/dsh-sdk-preset` 的 bundle patch 方式；
- 需要验证 ACP profile 不引入 web/webserver 依赖。

如果上游短期无法支持，可评估 SHE 自有 DSH 插件/包补丁，但必须按 DSH 官方扩展点实现，避免 monkey-patch ACP 内部实现。

### 4.2 SHE 协议与 runtime

建议新增/扩展字段（具体命名待确认）：

- `AgentSessionSpec.agentPreset?: string`
- `RuntimeSessionCreateRequest.agentPreset?: string`
- `RuntimeSessionView.agentPreset?: string`、`agentPresetLocked?: boolean`
- transport/operations：
  - 创建 session 时传 preset；
  - 查询 runtime 支持的 presets / default；
  - 首轮前切换 `selectPreset(sessionId, preset)` 或复用 ACP `set_config_option`；
  - 返回可读的 `conflict` / locked 错误。
- capability 协商：`agent.presets` 或等价能力位，表示该 runtime 支持 preset 选择；
- SHE 侧 AgentSession metadata 持久化 `agentPreset`，供 PWA / gateway 展示；
- Agent registration metadata 增加 `agentPreset` 作为 Agent 默认。

### 4.3 Agent adapter / sidecar / bridge

- `packages/adapters/agent-dsh/src/backend.ts`
  - `DshAcpBackend` 在 `session/new` 的扩展字段或 `_meta` 中带 preset；
  - 支持读取 ACP `configOptions` 中的 `agent_preset`；
  - 支持首轮前切换并处理 `agent-preset/locked`；
  - resume 时信任 DSH 记录的 preset，并回传 `agentPreset` / `locked`。
- `packages/adapters/agent-dsh/src/runtime-sidecar.ts` / `bin.ts`
  - 能力声明增加 preset 支持；
  - 可读取环境变量默认值（如 `SHE_DSH_DEFAULT_AGENT_PRESET=minimal`，仅作进程默认兜底）；
  - health/diagnostics 暴露当前默认 preset。
- `packages/agent-runtime/`
  - 协议类型、客户端、HTTP adapter 透传 preset 与 locked 状态。
- `apps/control-plane/src/agent-runtime/dsh-driver.ts`
  - diagnostics 显示 preset 能力、当前 session mode；
  - session create/update 调用 sidecar 的 preset 接口。
- `apps/control-plane/src/agent-runtime-manager.ts`
  - 解析生效 mode：session override > connector default > agent default > minimal；
  - 保存 Agent 默认 mode 和 Session 级 mode。
- 镜像/profile 构建：
  - dsh-acp worker 镜像内预置 acp profile 的 preset registry 和 minimal/standard 声明，registry default 设为 minimal；
  - 确保 model-proxy profile patch 只改模型配置，不覆盖 preset 配置。

### 4.4 PWA

- Agent 详情/配置页：
  - 对支持 preset 的 dsh-acp Agent 显示“dsh 模式”下拉：`minimal`（默认）/ `standard`；
  - 保存为 Agent 默认，只影响新会话；显示说明“已有会话按自身记录运行”。
- Chat / Session 创建：
  - 新建会话时可选 mode，默认取 Connector/Agent/系统默认；
  - 会话头部显示当前 mode；
  - 已锁定会话显示“模式已锁定，切换需新建会话”（或产品确认的快捷操作）。
- Agent diagnostics：
  - 显示 runtime 是否支持 preset、当前默认 mode、可用 mode 列表。

### 4.5 Gateway connector / `/` 命令

- Gateway 协议建议保持兼容，不为 preset 强改 `gateway.v1` 核心结构；通过现有 command 通道和可选扩展字段表达。
- 命令建议（待确认）：
  - `/mode`：显示当前会话 mode、可用 mode、是否 locked，以及 Agent/Connector 默认值；
  - `/mode minimal|standard`：设置当前会话/会话默认；
  - `/mode agent <agent-id> minimal|standard`：owner 设置 Agent 默认（可复用 `/model agent` 风格）；
  - 可增加 `/preset` 作为别名。
- 锁定行为待确认：
  - A. 报错并提示 `/session new`（推荐，语义最清晰）；
  - B. 更新 Agent/Connector 默认并自动新建会话；
  - C. 只更新“下一会话默认”，当前会话不变。
- feishu4dsh 侧：
  - 不需要理解 preset 语义；只需要透传 `/mode ...` 给 SHE `/v1/commands`，并渲染 SHE 返回的 text/card；
  - 如果 feishu4dsh 有本地命令白名单或本地 `/help` 文案，需要补充 `/mode` 入口；
  - connector 级默认 mode 如由 Companion/Connector 配置页保存，需要同步 connector env/配置文档。

## 5. 工作分解草案

### Phase 0：技术验证与上游协同

- [ ] 验证 `@deepseek-ai/dsh-sdk-preset` 的 preset 声明能否安全用于 acp profile（不引入 web 依赖、无重复注册）。
- [ ] 与 dsh 上游确认/实现 `@deepseek-ai/dsh-acp` 的 preset 支持：
  - [ ] default/显式 preset 传入；
  - [ ] setup 中 mount；
  - [ ] resume 按记录恢复；
  - [ ] ACP config option / locked 错误语义。
- [ ] 确认历史无 preset 会话的兼容策略。

### Phase 1：SHE runtime 协议与 dsh sidecar

- [ ] 协议增加 `agentPreset`、locked 状态和 preset capability。
- [ ] `DshAcpBackend` 接入 ACP preset 创建/恢复/切换。
- [ ] dsh-acp 镜像/profile 默认 preset = minimal。
- [ ] runtime health/diagnostics 暴露 preset 信息。
- [ ] 增加真实 Docker E2E：默认 minimal、切换 standard、首轮后 locked、resume 保持原 mode。

### Phase 2：PWA 配置

- [ ] Agent 默认 mode 配置与持久化。
- [ ] 新建 Session 时 mode 选择与默认值解析。
- [ ] Chat 会话 mode 展示、locked 状态与切换 UX。
- [ ] Agent diagnostics 显示 preset 能力。

### Phase 3：Gateway connector 与 `/` 命令

- [ ] Connector 默认 mode 配置（若确认需要）。
- [ ] Gateway 命令 `/mode`（及 `/preset` 别名）解析、权限、渲染。
- [ ] 命令执行链路：command-service -> agent-runtime-manager -> sidecar preset 切换/默认保存。
- [ ] feishu4dsh 透传与帮助文案协同检查。

### Phase 4：文档与回归

- [ ] 更新 `AGENT-RUNTIME-RECIPES.md`、`SANDBOX-AGENT-CONFIG.md`、`GATEWAY.md`、PWA/Agent 文档。
- [ ] 更新 feishu4dsh 协同检查文档。
- [ ] 单测、协议 conformance、真实 Docker E2E、PWA typecheck。

## 6. 验收标准（草案）

- [ ] 无任何覆盖配置时，新建 dsh-acp AgentSession 使用 `minimal`；抓取首轮模型请求可确认 system prompt / tools 与 minimal 一致。
- [ ] PWA 将 Agent 默认设为 `standard` 后，新会话使用 standard；已有会话 resume 保持原 preset。
- [ ] Connector 配置默认 mode 后，通过该 connector 创建的新会话遵守优先级。
- [ ] `/mode` 可查看当前模式与可选项；`/mode minimal|standard` 在未开始会话上可切换，在已开始会话上返回明确的 locked 提示（按最终确认策略）。
- [ ] sidecar 能力声明包含 preset 支持；非 dsh 或旧 runtime 不受影响。
- [ ] DSH ACP profile 中没有 host-plane / preset 重复注册，也没有引入 web UI 依赖。
- [ ] resume 场景不丢失 preset，不静默变更历史会话 mode。

## 7. 待拍板问题

1. `/` 命令最终命名为 `/mode` 还是 `/preset`？是否同时支持别名？
2. 已开始会话执行 `/mode` 时采用哪种策略：报错提示新建、更新默认并自动新建、还是仅保存下一会话默认？
3. Connector 默认与 Agent 默认的优先级：当前草案为“Connector 优先于 Agent 默认”，是否确认？
4. PWA 设置放在 Agent 详情、Sandbox 创建、还是全局设置？当前建议“Agent 默认 + 全局默认 minimal”，Sandbox/recipe 只负责 seed。
5. 历史无 preset 的 dsh-acp 会话：按保守策略继续 host-plane，还是统一在 resume 时迁到 minimal？
6. 首期只开放 minimal/standard，还是直接开放全部五种 preset（standard/chat/ptc/minimal/cordis）？
7. dsh-acp preset 支持走上游修改，还是由 SHE 维护受控 DSH 插件/补丁？
