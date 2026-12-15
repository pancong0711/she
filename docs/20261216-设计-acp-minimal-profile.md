# 设计：acp-minimal profile（SHE dsh ACP 的最小工具面装配）

> 日期：2026-12-16 · 状态：✅ **Slice 1 + 2 + 3 + 4 已实施**（overlay + recipe 变体 + 同一 sidecar 双后端 + PWA 逐会话覆盖 + Connector 默认模式 + Gateway `/mode`）
> 关联：`docs/CODE-AUDIT-2026-12-11-DSH-ACP.md`、`docs/AGENT-RUNTIME-RECIPES.md`、
> `docs/20261202-调研-dsh-web服务与OpenCode-HTTP兼容性.md`、
> feishu4dsh minimal 预设与 dsh-web 对齐核查结论、
> feishu4dsh `cordis.patch.yml`（同技术形态的已验证先例）。

## 1. 目标与非目标

**目标**

- 为 dsh ACP runtime 提供一个**最小工具面**的 profile 变体（暂名 `acp-minimal`）：
  模型可见的原生工具收敛为**持久 shell（bash）一个**，减少无关工具 schema 与
  注入上下文对大模型的干扰（pi coding agent 思路：让模型用 shell 自己造工具）。
- SHE 全链路兼容：model-proxy（she-proxy provider）、审批（permission →
  `session/request_permission`）、Team MCP 注入、resume/cancel、能力画像上报。

**非目标**

- 首版不做同一 sidecar 内**会话级** preset 切换——该需求先由"两个 Agent/recipe 变体"满足；
  Slice 3/4 已扩展为同一 sidecar 双后端路由 + 逐会话/Connector/Agent 模式优先级（见 §9/§10）。
- 不改 DSH 上游；不使用 `dsh --profile sdk-minimal`（那是 SDK 协议，不是 ACP）。

## 2. 背景结论（摘要）

- dsh-web/desktop 的 `minimal`/`standard` 是 **agent preset**（会话级插件组合），
  由 web-app bundle 挂 `agent-preset-registry` 实现；`dsh --profile acp` 不挂这套
  机制，直接用 `dsh-base` 的宿主面工具行（约 26 个），且 ACP surface 明确不支持
  modes/plans/fork 等交互扩展。
- ACP 的 `configOptions` 只有 model/reasoning_effort；给 PWA 加开关解决不了问题，
  缺的是装配层。
- feishu4dsh 证明：**bundle/profile patch 即可在非 web profile 上复刻 preset 层**
  （disable 宿主模型面行 + insert registry + 自带 preset 声明），无需上游改动。

## 3. 技术方案

### 3.1 形态选择：首版 = `acp` profile + 显式 `--patch` overlay

实际真机验证（dsh 0.3.0-rc.2）否定了"直接建一个 `acp-minimal` profile 目录"的
朴素做法：**dsh 只会对 shipped profile 名（acp/web/sdk/...）自动套用模板，未知
profile 名不会自动继承 `dsh-acp-app`**。未初始化时直接 `dsh --profile acp-minimal`
会报 `profile "acp-minimal" does not exist`；即使从 base 初始化也只挂 `dsh-base`，
没有 ACP server。正确的首版形态是：

```text
dsh --profile acp --patch /opt/she/dsh-acp/acp-minimal.cordis.patch.yml
```

- 宿主面 disable + insert 最小组合全部放在 overlay 文件里，不新建 profile 目录；
- 对外仍称 `acp-minimal` 变体：worker launcher 接受
  `SHE_DSH_PROFILE=acp-minimal`，将其映射为 `SHE_DSH_PROFILE=acp` +
  `SHE_DSH_PATCH_FILES=.../acp-minimal.cordis.patch.yml`；
- 不用 preset registry（`agent-preset-registry` 保持 disabled）：单装配、无 roster、
  无"标签生效≠组合生效"类陷阱（兼容性核查中的已知教训）。

**B（演进）**：若将来需要多变体共存/会话级切换，再升级为 `agent-preset-registry`
+ `preset-*` 声明，或照 sdk-server 在 `composeAgent` setup 里 `agentPresets.mount()`。

### 3.2 装配清单

**必须保留（host 面，非模型工具，拆了引擎就坏）**

| 行 | 理由 |
|---|---|
| core / agent-loop / session 持久化 / projection cache | ACP list/resume/close 依赖 |
| llm adapters（含 `llm-pi-ai` provider 行）、`agent-default-model` | model-proxy 的 she-proxy 写在这两处 |
| credentials / account | ACP profile 保留凭据存储（headless 才禁用） |
| sandbox policy / user-approval seam | permission ↔ SHE 审批桥接 |
| tools 注册表、terminal service（pty + terminal-bash 后端行）、fs seam、working-directory | 持久 shell 本体与 cwd 语义 |
| compaction 组（见 3.3） | 长驻 worker 超限防护 |
| mcp-manager | ACP `session/new` 注入的 she_team MCP 靠它变成模型可见工具 |
| dsh-acp / dsh-acp-app 行、cmdline/startup provider、HMR disabled | ACP server 与启动契约 |

**从 base 宿主面 disable（对照 feishu4dsh 清单裁剪）**

实际落地清单（`packages/adapters/agent-dsh/dsh-profile/acp-minimal.cordis.patch.yml`）：

`tool-bash`（one-shot，换成 persistent）、`tool-pwsh`、`tool-jobs`、`tool-fs`、
`tool-fs-search`、`skill-filesystem`、`tool-skill`、`command-goal`、`tool-goal`、
`plan-mode`、`tool-subagent-control`、`tool-subagent`、`tool-subagent-fork`、
`workflow-ptc`、`tool-workflow`、`tool-agent-team`、`agent-instructions`、
`tool-todo`、`tool-web`、`tool-plugin-manager`。

**恢复/保留的宿主面行**

- `compaction-basic`、`command-compact`、`tool-result-pruner`、`image-offload`：ACP
  无通道 `/compact`，保留宿主自动压缩（见 3.3）；
- **插入 terminal 服务链**：0.3.0-rc.2 的 `dsh-base` 本身不挂 `dsh-terminal` /
  `dsh-terminal-bash`（web/sdk preset 是把它们放在 preset 组内）。ACP 扁平组合
  要挂持久 shell，必须自己插入 `@deepseek-ai/dsh-terminal` +
  `@deepseek-ai/dsh-terminal-bash` + `@deepseek-ai/dsh-tool-bash-persistent`
  （Windows 对应 pwsh 变体），否则 persistent-bash 因缺 `terminals` 服务无法激活。

要点：

- **subagent/workflow 必须关**：dsh 内部委派对 SHE Task/Topic/授权体系不可见；
  协作走 Team MCP。
- **plugin_manager 必须关**：运行期自我修改破坏"镜像即 runtime"的可审计性。
- **tool-web 关**：出网策略由 SHE egress/model-proxy 决定，不由装配默认给。
- **terminal 辨析**：关的是 `tool-terminal`（terminal_* 六工具的交互面，base 默认
  本就不挂，无需 disable）；**保留** `@deepseek-ai/dsh-terminal` +
  `terminal-bash` 后端行——persistent bash 建在其上。`terminal-panel`
  （user_terminal_*）web 专属，不在本 profile。
- 已知坑（照抄 feishu4dsh 口径）：disable 按 id 静态解析、不能条件化；上游删行
  （如 `tool-ralph`、0.3 的 `tool-subagent-list-agents`）会产生一条
  `patch: entry "..." not found` 告警——**保持同名静态 disable**，行为等价，代价是
  一条文档化的启动告警（feishu4dsh COMPATIBILITY §7.1 先例）。

**模型最终工具面（验收基准）**

```text
原生：bash（persistent，owner-isolated PTY）
注入：mcp__she_team__*（sidecar 按 session token 注入；worker 型可关）
```

### 3.3 压缩栈决策：与 feishu4dsh minimal 相反，**保留宿主压缩**

feishu4dsh minimal 刻意零挂载，用飞书通道 `/compact` 兜底（见 feishu4dsh 侧 minimal 核查结论）。
acp-minimal 没有等价的通道命令面：

- ACP surface 无 slash commands（`/compact` 不可达）；
- SHE 长驻 worker 会话超限即 turn 失败，而 Topic/session 生命周期由 control-plane
  记账，不适合"手动压缩开新会话"。

因此 acp-minimal **不 disable** `dsh-base` 宿主面已有的 `compaction-basic`（实际取证：
0.3.0-rc.2 的 acp profile 默认就挂着它），overlay 也不再插入第二个副本——两个实例
会重复压缩同一会话。`command-compact` 虽在宿主面注册，但 ACP 不暴露 slash 命令，
对模型不可见。`tool-result-pruner` / `image-offload` 同属宿主压缩辅助行，一并保留。

注意两点：

1. 自动压缩 = 额外 summarize 模型请求（sdk-minimal 同款语义），token 预算要计入；
2. 参考 `sdk-minimal-checkpoints`：压缩失败会停发模型/工具调度——SHE 侧要把该失败
   映射为可见错误而非静默卡死。

### 3.4 persona

自定义一句 SHE 语义（覆盖 base/acp-app 的 coding-agent persona）：说明它是 SHE
TeamGroup 成员、协作经 `she_team` MCP 工具、文件操作通过持久 shell。避免模型臆想
存在 read/edit/subagent 等未挂载工具。已落地文案见 overlay 的 `system-prompt`
行（保留 `{{model}}` 变量；dsh system-prompt 路由只接受已注册变量，未注册变量会在首轮请求前抛错）。

## 4. SHE 侧配套改动点（实施工作单素材，本稿不动代码）

| 位置 | 改动 | 状态 |
|---|---|---|
| `packages/adapters/agent-dsh/src/bin.ts` / `backend.ts` | 支持 `SHE_DSH_PROFILE`（默认 `acp`）与 `SHE_DSH_PATCH_FILES`（冒号分隔，自动生成 repeatable `--patch`）；`dshAcpArgs()` 集中 argv 构造 | ✅ Slice 1 |
| `packages/adapters/agent-dsh/dsh-profile/acp-minimal.cordis.patch.yml` | 最小面 overlay 单一来源；`build-dsh-acp-runtime-asset.sh` 同步复制到 `apps/companion/runtime-assets/` | ✅ Slice 1 |
| `apps/companion/sandbox-agent-image-build.mjs` | 镜像 COPY overlay 与两个 launcher；`she-dsh-acp-start`（完整 acp + 别名）与 `she-dsh-acp-minimal-start`（固定 acp+overlay）；`runtimeChecks` 校验全部资产 | ✅ Slice 1 / 2 |
| `apps/companion/sandbox-agent-recipes.mjs` | 新增 `dsh-acp-minimal` recipe（同源 @deepseek-ai/dsh、独立 image 标签与 minimal launcher；推荐顺序 opencode → dsh-acp → dsh-acp-minimal → qwen-code-0）；PWA 新建 Sandbox 可直接选 | ✅ Slice 2 |
| `apps/broker/src/agent-model-proxy-config.ts` | 不改：acp-minimal 复用 `profiles/acp/cordis.patch.yml`（无需写可能造成畸形 profile 的 `profiles/acp-minimal` 目录） | ✅ 已确认无需改 |
| `apps/control-plane/src/agent-runtime/dsh-driver.ts` | 诊断同时接受 `profiles/acp` / `profiles/acp-minimal` | ✅ Slice 1 |
| 能力画像 | `supportsHostMediatedTeamTools(kind='dsh')` 按 sidecar runtime 判定，不受 profile 影响；`teamToolsPolicy:'none'` 时 `teamTools` 已按 policy 上报为 `none` | ✅ 已收敛 |
| PWA | 通过 recipe 选择 `dsh-acp`（完整）或 `dsh-acp-minimal`（精简）；Chat 新建 Session 可临时覆盖模式，GatewayPanel 可设 Connector 默认 | ✅ Slice 2（recipe） / ✅ Slice 4（逐会话 + Connector 默认） |
| `scripts/build-dsh-acp-minimal-worker-image.sh` / `runtime-image-manifest.mjs` / `e2e-runtime-sidecars.mjs` | 独立 minimal worker 镜像构建入口、manifest 条目、侧车 E2E runtime 列表 | ✅ Slice 2 |

## 5. 验收清单

1. `dsh --profile acp --patch <overlay> --dump-config`：仅剩预期行；boot 无 error（允许 §3.2
   所述文档化告警一条）。
2. 首个 prompt 的请求头快照：原生工具 = `[bash]`（+ 注入的 `mcp__she_team__*`）；
   system prompt 无 AGENTS.md/skills/time-context 注入。
3. 功能矩阵：prompt stream / cancel / permission 审批往返 / sidecar 重启后 resume /
   model discovery 与 prompt 级 model override / `SHE_DSH_MAX_CONCURRENT_PROMPTS=2`。
4. model-proxy：真实 key 不进 sandbox；`profiles/acp/cordis.patch.yml` 合并
   she-proxy 成功；用户既有 provider 不被覆盖（复用 broker 现有 merge 测试模式）。
5. 压缩：构造超阈值长会话，确认自动压缩发生且失败时 SHE 侧可见。
6. 版本矩阵 CI：维护"dsh base 行 id × 发行版本"对照表（当前基线 0.2.2-rc.5 /
   0.3.0-rc.2），上游改名/删行时测试先红。

## 6. 风险与开放问题

- **上游行漂移**：最大长期成本；对策即 §5.6 的对照表 + 升级回归（feishu4dsh
  兼容性核查问题大多源于此）。
- **Team MCP 与 minimal 的产品张力**：若要求"零预设工具"，需 `SHE_DSH_TEAM_TOOLS=0`，
  但该 Agent 即失去协作面（只能做纯执行 worker）——按 Agent 角色二选一，写入
  recipe notes。
- **压缩请求计费**：summarize 走 she-proxy，会计入宿主 credential 用量；SHE 侧事件
  归属（task token 统计）需确认是否区分。
- **命名**：`acp-minimal` vs `acp-she`——倾向 `acp-minimal`，与 dsh 生态词汇一致。
- **0.2.2-rc.5 回滚时的工具面差异**：0.3.0 已把 `tool-working-directory` 从
  dsh-base 移除（cwd 改由 user context 提供），0.2.2 仍挂该模型工具。为避免 0.3.0
  每次 boot 产生 `patch: entry "tool-working-directory" not found` 静态告警，
  overlay 未加对应 disable；因此回滚到 0.2.2 时模型面会多一个 `working_directory`
  工具，属于已知轻微差异。默认/推荐版本 0.3.0-rc.2 的工具面严格为 `bash` + MCP。

## 7. Slice 1 实施记录（2026-12-16）

**已实现**

- `DshAcpBackendOptions` 新增 `profile` / `patchPaths`；`dshAcpArgs()` 负责构造
  `['--profile', name, '--patch', file...]`，显式 `args` 仍可完全覆盖。
- sidecar 环境变量：
  - `SHE_DSH_PROFILE`：默认 `acp`；
  - `SHE_DSH_PATCH_FILES`：冒号分隔的 overlay 列表，按顺序变成 repeatable `--patch`。
- overlay 单一来源位于 `packages/adapters/agent-dsh/dsh-profile/acp-minimal.cordis.patch.yml`；
  构建 sidecar 资产时同步复制到 `apps/companion/runtime-assets/`，运行时镜像 COPY 到
  `/opt/she/dsh-acp/acp-minimal.cordis.patch.yml`。
- worker launcher 默认 `SHE_DSH_PROFILE=acp`；`SHE_DSH_PROFILE=acp-minimal` 是别名：
  转成 `SHE_DSH_PROFILE=acp`，并在未显式提供 `SHE_DSH_PATCH_FILES` 时指向镜像内
  overlay（原因见 §3.1：dsh 自定义 profile 不会自动继承 acp 模板）。
- broker `configureDsh` 保持 `headless` / `acp` 两个 profile；minimal 复用 acp
  profile 的 `cordis.patch.yml`（避免写入没有 `package.json` 的畸形 profile 目录）。
- control-plane dsh 诊断兼容 `profiles/acp` 与 `profiles/acp-minimal`。

**真实 dsh 0.3.0-rc.2 取证**

在隔离 `DSH_HOME` 下用 npm 安装 `@deepseek-ai/dsh@0.3.0-rc.2` 执行：

```text
dsh --profile acp --patch .../acp-minimal.cordis.patch.yml --dump-config   ✓ 退出 0，无告警
dsh --profile acp --patch .../acp-minimal.cordis.patch.yml --help          ✓ 退出 0，无 stderr
dsh --profile acp --patch .../acp-minimal.cordis.patch.yml </dev/null      ✓ 全量 boot + stdin EOF 正常退出，无 stderr
dsh --profile acp-minimal --help                                           ✗ 未初始化时 profile 不存在
  → 证实 minimal 必须是 acp + overlay，而非新 profile 名
SHE sidecar（真实 dsh 0.3.0-rc.2）：
  SHE_DSH_PROFILE=acp SHE_DSH_PATCH_FILES=.../acp-minimal.cordis.patch.yml
  → GET /v1/health 200 {ok:true, adapterId:'dsh'}
  → child argv 实抓：--profile acp --patch .../acp-minimal.cordis.patch.yml
```

组合结果（Linux）：

- 活跃模型工具仅 `minimal-persistent-bash`（`@deepseek-ai/dsh-tool-bash-persistent`）；
- `minimal-terminal` / `minimal-terminal-bash` 作为终端服务后端一并挂载；
- 宿主 `compaction-basic` / `command-compact` / `tool-result-pruner` / `image-offload` 保留；
- `tool-agent-team` 为 0.3 新增行，0.2.x 回滚时该静态 disable 会产生一条无害的
  `patch: entry "tool-agent-team" not found` 告警（保持静态 disable 以兼容版本演进）。

## 8. Slice 2 实施记录（2026-12-16）

**PWA / Companion recipe 变体**

- 新增 recipe `dsh-acp-minimal`：
  - `runtime.kind: 'dsh'`（复用现有 DshSandboxDriver / 路由 / 审批 / model-proxy）；
  - `runtime.command: ['she-dsh-acp-minimal-start']`；
  - `image: 'she-dsh-acp-minimal-worker:0.1.0'`，`imageBuildMode: 'runtime-worker'`；
  - 推荐顺序：`opencode → dsh-acp → dsh-acp-minimal → qwen-code-0`，PWA Sandbox 创建页
    直接可选，无需手写 env。
- 镜像内同时提供两个 launcher：
  - `she-dsh-acp-start`：默认 `acp`；兼容 `SHE_DSH_PROFILE=acp-minimal` 别名；
  - `she-dsh-acp-minimal-start`：固定 `SHE_DSH_PROFILE=acp` +
    `SHE_DSH_PATCH_FILES=/opt/she/dsh-acp/acp-minimal.cordis.patch.yml`。
- 因为 recipe id 与镜像 `she.agent.id` 标签一致（`dsh-acp-minimal`），PWA 的
  `checkSandboxAgentImage`、镜像 pin、构建 tag（`she-agent-dsh-acp-minimal:<ver>`）
  全部沿用现有机制，无需特殊兼容分支。
- 新增构建脚本 `scripts/build-dsh-acp-minimal-worker-image.sh`，并在
  `scripts/runtime-image-manifest.mjs` 与 `scripts/e2e-runtime-sidecars.mjs` 注册该 runtime。
- `scripts/build-runtime-worker-image.mjs` 的额外资产查找增加 canonical adapter 源回退，
  独立脚本无需先跑 `pnpm runtime:assets`。
- **minimal 镜像内固化 `ENV SHE_DSH_PATCH_FILES=.../acp-minimal.cordis.patch.yml`**：
  真实容器 E2E 发现 sidecar 被直接重启时不会经过 launcher，若只靠 launcher 传 env，
  重启后会回落到完整 host-plane 工具面；固化到镜像 ENV 后重启仍保持 minimal。

**真实 Docker E2E（本机执行，2026-12-16）**

```text
bash scripts/build-dsh-acp-minimal-worker-image.sh --base-image node:24-bookworm
  ✓ she-dsh-acp-minimal-worker:0.1.0

SHE_E2E_RUNTIME=dsh-acp-minimal SHE_E2E_PROMPT=1 SHE_E2E_RESTART=1 node scripts/e2e-runtime-sidecars.mjs
  ✓ status ok, adapterId dsh, version 0.3.0-rc.2
  ✓ sessionCreated / sessionResumed / prompted / teamToolBridged / cancelProbe
  ✓ restartResumed / teamToolBridgedAfterRestart
  ✓ mock provider 实抓 toolNames（重启前后一致）：
      非 MCP 原生工具 = ['bash']（+ list/read_mcp_resource* + mcp__she_team__*）

bash scripts/build-dsh-worker-image.sh --base-image node:24-bookworm
SHE_E2E_RUNTIME=dsh SHE_E2E_PROMPT=1 node scripts/e2e-runtime-sidecars.mjs
  ✓ 标准 dsh-acp 镜像回归通过

dsh 0.2.2-rc.5 回滚组合：
  dsh --profile acp --patch .../acp-minimal.cordis.patch.yml </dev/null
  ✓ boot 退出 0，无 stderr（0.2.2 额外保留 tool-working-directory，见 §6）
```

**验证状态**

- `tsc -b` ✓
- `vitest run` ✓ 179 files / 874 tests（含新增 `acp-minimal-overlay.spec.ts`、
  `dsh-acp-minimal` recipe / 镜像 / 构建上下文用例）
- 真实 dsh 0.3.0-rc.2 组合 + sidecar health smoke ✓（Slice 1 记录）
- 真实 Docker E2E（minimal + 标准 dsh-acp 回归）✓（见上）

**已知未做**

- 会话级 minimal/standard 切换（Slice 3 已以双 backend 路由实现，见 §9）；
- `teamToolsPolicy: none` 时 capability 上报口径调整；
- 将 minimal 变体暴露为已有 sandbox 的原地切换/迁移（当前需新建 sandbox 选择 recipe）。

## 9. Slice 3 实施记录（2026-12-16）：同一 sidecar 内 standard/minimal 会话路由

> 环境契约演进说明：Slice 2 曾把 minimal overlay 写入镜像 `SHE_DSH_PATCH_FILES`；Slice 3 引入双后端后改为 `SHE_DSH_DEFAULT_MODE` + `SHE_DSH_MINIMAL_PATCH_PATH`。`SHE_DSH_PATCH_FILES` 仅保留为全局额外 overlay，不再由 minimal 镜像设置。

**目标**：一个 `dsh-acp` / `dsh-acp-minimal` sandbox 不再绑定单一工具面；同一个
sidecar 内按 Agent 默认 / Session 创建参数选择 `standard` 或 `minimal`，已有会话按
创建时的模式恢复。

**Sidecar 双后端**

- 新增 `DshAcpModeBackend`（`packages/adapters/agent-dsh/src/mode-backend.ts`）：
  - 内部持有两个长驻 `DshAcpBackend`：
    - `standard`：`dsh --profile acp`（完整 host-plane 工具面）；
    - `minimal`：`dsh --profile acp --patch .../acp-minimal.cordis.patch.yml`；
  - 按 `agentPreset` 的取值把每个 ACP Session 路由到对应后端；
  - 会话状态文件拆分：standard 沿用原 `dsh-sessions.json`（兼容历史会话），
    minimal 使用 `dsh-sessions.minimal.json`；重启后按 store 探测恢复 mode；
  - 能力声明新增 `session.agent-preset`；
  - Team MCP token 在双后端间按 token 归属路由，不改变现有 per-session token 语义。
- 环境变量契约：
  - `SHE_DSH_DEFAULT_MODE`：`standard`（默认）或 `minimal`；
  - `SHE_DSH_MINIMAL_PATCH_PATH`：minimal overlay 路径；设置后启用双后端路由；
  - `SHE_DSH_PATCH_FILES`：仍作为应用到两个后端的额外全局 overlay。
- 镜像：
  - `dsh-acp` 与 `dsh-acp-minimal` 两个镜像都内置 overlay 与
    `SHE_DSH_MINIMAL_PATCH_PATH`；
  - 只有默认模式不同：`dsh-acp` = `standard`，`dsh-acp-minimal` = `minimal`；
  - `she-dsh-acp-minimal-start` 固定默认 minimal；`she-dsh-acp-start` 兼容
    `SHE_DSH_PROFILE=acp-minimal` 别名。

**SHE 协议与 control-plane**

- 协议新增可选字段：
  - `AgentSessionSpec.agentPreset`
  - `RuntimeSessionCreateRequest.agentPreset` / `RuntimeSessionView.agentPreset`
  - `RuntimeCapability: 'session.agent-preset'`
  - `AgentInstanceView.agentPreset`
  - `UpdateAgentRegistrationRequest.agentPreset`
- `AgentRuntimeManager`：
  - 从 AgentRegistration metadata `agentPreset` 读取默认值并暴露在 Agent 视图；
  - `PATCH /v1/agents/<id>` 可设置/清除；仅允许 long-lived dsh ACP Agent，
    合法值 `standard` / `minimal`；
  - `resolveSandbox` 把 `agentPreset` 交给 TaskRunner。
- `TaskRunner`：仅在**新建** runtime session 时传 `agentPreset`；resume 不覆盖，
  因此已有会话模式保持稳定。

**PWA**

- Agents 诊断面板新增「dsh Agent 模式」卡片（仅 `kind=dsh` 且具备
  `agent.session.resume` 时显示）：显示当前值并提供 `standard` / `minimal` /
  留空恢复运行时默认；说明已有会话不会被静默改模式。
- 逐会话创建时的临时覆盖与 gateway `/mode` 命令仍为后续工作。

**真实 Docker E2E（2026-12-16）**

```text
构建 she-dsh-acp-worker:0.1.0 与 she-dsh-acp-minimal-worker:0.1.0
SHE_E2E_RUNTIME=dsh,dsh-acp-minimal SHE_E2E_PROMPT=1 SHE_E2E_RESTART=1 SHE_E2E_DSH_MODES=1   node scripts/e2e-runtime-sidecars.mjs

两个镜像均通过：
  - 同一 sidecar 分别创建 agentPreset=minimal / standard 的两个 Session；
  - mock provider 实抓原生工具面：
      minimal  = ['bash']
      standard = 23 个（apply_patch/bash/edit/glob/grep/read/read_image/write/subagent/...）；
  - prompt / Team MCP / cancel / restart resume / restart 后 Team MCP 全部通过。
```

**验证状态**

- `pnpm typecheck` ✓
- `pnpm test` ✓ 180 files / 880 tests
- 本地真实 dsh 0.3.0-rc.2 双后端 argv 冒烟 ✓（minimal 带 `--patch`，standard 不带）
- 真实 Docker E2E（双镜像 mixed mode + restart）✓

**已知边界**

- 现有的 `dsh-acp` sandbox 若之前已创建会话，其会话状态在 standard store；设为
  minimal 只影响之后新建的会话；
- 同一次 PWA Chat 新建会话时临时指定 mode、`/mode` 命令、Connector 默认覆盖已在 Slice 4 补齐（见 §10）；
- 两个 dsh 进程共享同一 DSH_HOME（profile `acp`），但各自使用独立 sidecar session
  store；这是刻意设计，避免 profile 目录分叉。

## 10. Slice 4 实施记录（2026-12-16）：逐会话覆盖、Connector 默认与 `/mode`

**目标**：在不破坏“模式在 Session 创建时固定”的前提下，补齐从 PWA Chat 到
Gateway/Connector 的新建会话模式入口，并把优先级收敛为：

```text
Session 创建时显式模式 > Connector 默认 > Agent 默认 > Runtime 默认
```

**协议与持久化**

- `SubmitTaskRequest.agentPreset` / `CreateAgentSessionRequest.agentPreset`：新建
  Session 时显式指定模式；`AgentSessionView.agentPreset` 从 `metadata.agentPreset`
  投影出来。
- `ConnectorInstanceView.agentPreset`：Connector Registry 保存 dsh ACP 新会话默认
  模式；`connector-routing` / `GatewayMessageRoute` 透传该默认值，且仅允许绑定到
  long-lived dsh ACP Agent 的 Connector 设置。
- `AgentSession.metadata.agentPreset` 成为会话创建时固化模式的唯一起源：
  - `TaskSubmissionService` 只在**新建** SHE AgentSession 时解析并写入；
  - 复用/恢复已有 SHE Session 时不覆盖 metadata；
  - `TaskRunner` 在首次创建 runtime session 时优先读取 SHE Session metadata 的
    `agentPreset`，其次才用 Agent 当前默认值；runtime resume 不传模式。

**PWA 入口**

- Chat 新建 Session 时（仅 long-lived dsh ACP Agent）显示「新会话 dsh 模式」选择：
  跟随 Agent 默认 / `standard` / `minimal`；提交后模式固化，已有 Session 选择器
  展示 `session.agentPreset` 且不再允许覆盖。
- Gateway 面板 Connector 编辑项新增「dsh 新会话默认模式」，仅对已绑定 dsh ACP
  Agent 的 Connector 可编辑；保存时后端同样校验绑定 Agent 能力。
- Agents 诊断面板继续提供 Agent 级默认模式（只影响后续新会话）；
- dsh ACP sidecar 诊断新增 `agent-preset` 检查与 `info.agentPresets`：只有 sidecar 实际
  宣告 `session.agent-preset` 时才显示 ok；旧镜像/单后端 sidecar 显示 warn 并提示重建镜像。

**Gateway `/mode` 命令**

- `/mode`：展示当前活跃 Session 模式、下一新会话默认值、Connector 默认与 Agent 默认；
- `/mode standard|minimal`：owner 设置当前 Connector 的新会话默认模式；
- `/mode default`（别名 `auto` / `clear`）：清除 Connector 覆盖，回落到 Agent / 运行时默认；
- 普通 user 或非 dsh ACP Connector 修改时 fail-closed；不会修改已有 Session 的模式。

**真实 Docker E2E（重启恢复 mixed mode）**

`scripts/e2e-runtime-sidecars.mjs` 在重启前创建 minimal/standard 两个 Session 并验证
工具面，重启 sidecar 后新增 `runDshModeRecoveryProbe()`：

```text
SHE_E2E_RUNTIME=dsh,dsh-acp-minimal SHE_E2E_PROMPT=1 SHE_E2E_RESTART=1 SHE_E2E_DSH_MODES=1   node scripts/e2e-runtime-sidecars.mjs

两个镜像均通过：
  - 重启后 GET /v1/sessions/<id> 仍报告原 agentPreset（minimal/standard）；
  - 重启后对同一会话继续 prompt：
      minimal 原生工具 = ['bash']
      standard 原生工具 = 23 个（apply_patch/bash/edit/glob/grep/read/read_image/write/subagent/...）
```

**验证状态**

- `pnpm typecheck` ✓
- `pnpm test` ✓ 181 files / 889 tests
- 真实 Docker E2E（双镜像 restart 前后 mixed-mode 工具面）✓
- `pnpm notices:check` ✓
- `pnpm security:check` ✓

**仍待后续**

- 已有旧镜像 sandbox 的原地镜像升级/迁移流程（双后端能力依赖新镜像；重建或后续
  sandbox image update 后，Agent/Connector/Session 入口即可直接使用）；
- 逐消息临时覆盖（当前语义仍为逐新 Session 固定，不随消息切换）；
- `teamToolsPolicy: none` 下更细的运行时能力展示口径（能力画像已按 policy 返回 none）。

---

*状态：Slice 1 + 2 + 3 + 4 已实施并完成单测与真实 Docker E2E。*
