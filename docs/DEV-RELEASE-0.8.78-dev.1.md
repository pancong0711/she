# SHE dev release 0.8.78-dev.1 / core 0.4.75-dev.1

> Channel: `dev`
> Companion: `0.8.78-dev.1`
> Core: `0.4.75-dev.1`
> 主题：Codex 非 OpenAI 路由 Prompt 适配与 SHE 注入提示词精简
> 状态：本地构建与门禁通过，正在发布到 GitHub Release `dev` 与 Pages dev 通道。

## 发布内容

本版本建立在已发布的 `0.8.77-dev.1` 之上，修复 Codex 在 Aliyun/Kimi 等非 OpenAI Chat-only 路由上收到 GPT 官方 prompt 与缺少 Responses→Chat 终态映射的问题，并统一精简 SHE 自有 prompt 注入。

### 1. Codex base instructions 按路由分流

- `apps/broker/src/model-proxy-writers/codex-model-template.ts` 保留官方模板为 `CODEX_OPENAI_BASE_INSTRUCTIONS`，新增 694 chars 的 `CODEX_COMPACT_SHE_INSTRUCTIONS`。
- `apps/broker/src/model-proxy-writers/codex.ts` 仅在 provider 为 `openai` / `azure` / `azure-openai` 且 `apiProtocols` 未声明或包含 `openai-responses` 时写入官方模板；其它路由（`openai-chat` 适配、Aliyun/Kimi/第三方 provider、未知 provider、legacy 单路由）fail-safe 写入紧凑模板。
- 紧凑模板不含 GPT-6/Codex 身份、`commentary`/`final`/`analysis` channel 语义，也不引用 `functions.send_message_to_user_async`、`functions.request_user_input_async`、`skills.list`、`skills.read` 等实际不存在的工具名。
- 保留“有剩余工作时同一响应必须包含下一 tool call；不得以计划/进度句结束 turn”的规则。

### 2. Responses→Chat 适配器修复

- 相邻 system/developer 消息合并为一条 system（`\n\n` 连接），不跨越 user/assistant/tool 消息。
- 捕获并映射上游 Chat `finish_reason`：
  - `stop` / `tool_calls` / `function_call` / 缺失 → `response.completed`；
  - `length` → `response.incomplete`，`incomplete_details.reason = max_output_tokens`；
  - `content_filter` → `response.failed`，`error.code = content_filter`；
  - 未知值 → `response.failed`（`upstream_finish_reason`），避免静默成功。
- 流式与非流式均支持 legacy `function_call`，缺失 `call_id` 时生成稳定的 `call_generated_<n>`，并保留 namespace/name 往返映射。

### 3. SHE 自有 prompt 精简

| Prompt | 实施前 | 实施后 | 目标 |
|---|---:|---:|---:|
| Codex 非 OpenAI `base_instructions` | 18,141 | 694 | ≤1,200 |
| Team task context（Worker） | 1,092 | 649 | ≤650 |
| Team task context（Coordinator，4 成员） | 1,921 | 1,195 | ≤1,250 |
| File delivery context | 313 | 166 | ≤180 |
| Mailbox team context（Coordinator / Worker） | 772 / 725 | 244 / 245 | ≤300 |
| Auto-continuation prompt | 396 | 219 | ≤220 |
| DSH minimal SHE persona | 247 | 247（保持不变） | 保持短小、模型无关 |

- `communication-delivery-worker.ts`：provenance/surface 规则单句化，batch `Reply policy` 只出现一次。
- `team-tool-service.ts`：pointer 模式删除与 Team context 重复的默认 `result.md` 写法，保留 title/brief/inputs/result/request 结构与 shared-workspace 引用。
- `approval-routing-notifier.ts`：保留审批元数据，操作说明压成一行。
- `task-wait-service.ts`：reply wait 与 child task.report 共用紧凑 `[SHE wait resolved]` 模板。
- `task-runner.ts`：附件提示改为单句 untrusted-data 说明，保留路径/类型/大小元数据；`task.auto_continuation` 事件补充 `runtime` / `adapterId` / `sandboxName` / `agentPreset` / `routeId` / `providerId` / `modelId`。
- `turn-completion-guard.ts`：auto-continuation prompt 保留“不得以计划/进度结束”和 concrete blocker 语义。
- 按“已足够精简不再删减”的原则，DSH minimal persona、任务澄清、shared-workspace、escalation 等短文本保持不变。

### 4. DSH 检查结论

- DSH 未发生“把 GPT 官方 prompt 注入非 OpenAI 模型”的问题，本版本没有修改任何 DSH 源码、overlay、persona 或 model-proxy writer。
- `dsh-acp` standard 继续使用 DSH 上游 prompt/工具面；`dsh-acp-minimal` 仍只通过 overlay 注入 247 chars、模型无关且与真实工具一致的短 persona。
- 源码 overlay 与 Companion runtime asset 内容一致；`acp-minimal-overlay` 单测继续通过。

### 5. 未改变的部分

- 不修改 Team MCP input schema、Gateway API、Companion API、SQLite schema、权限或审批逻辑。
- 不修改 Codex 二进制、provider/model 目录格式、`wire_api = "responses"` 或 tool schema。
- 保留进度句兜底与有界自动续跑，不因 prompt/适配器修复而删除安全网。

## 审核结论

| 项目 | 状态 | 位置 |
| --- | --- | --- |
| Codex base instructions 按路由分流 | 已实现 | `apps/broker/src/model-proxy-writers/codex-model-template.ts`、`codex.ts` |
| Responses→Chat system/developer 合并 | 已实现 | `packages/model-proxy/src/protocols/openai-responses-chat/request.ts` |
| `finish_reason` 终态映射与 legacy `function_call` | 已实现 | `packages/model-proxy/src/protocols/openai-responses-chat/response.ts` |
| Team/file/mailbox/approval/wait/attachment/auto-continuation 精简 | 已实现 | `apps/control-plane/src/*`、`packages/control/src/*` |
| `task.auto_continuation` 维度观测字段 | 已实现 | `packages/core/src/events.ts`、`packages/control/src/task-runner.ts` |
| DSH standard/minimal 范围不变 | 已确认 | `packages/adapters/agent-dsh/dsh-profile/acp-minimal.cordis.patch.yml`、`apps/broker/src/model-proxy-writers/dsh.ts` |

## 兼容性与部署

- 宿主侧 Responses→Chat 适配器修复即时生效，无需重建 sandbox。
- Codex `base_instructions` 写入 sandbox 内 `~/.codex/she-model-catalog.json`；已存在的 Codex sandbox 需要重新应用 model-proxy 配置（重写 catalog）或重建后才会使用新的紧凑模板。
- `task.auto_continuation` 仅新增可选事件字段，不改变既有协议字段。
- 运行配对建议：Kimi 模型优先 Kimi Code ACP；Aliyun/Qwen 等 Chat-only 模型优先 Chat 原生 harness；Codex 优先 OpenAI Responses 原生模型或经过真实 tool-calling 验证的路由。

## 验证

```text
pnpm release:check-versions              ✓ companion=0.8.78-dev.1 core=0.4.75-dev.1
pnpm notices:check                       ✓
pnpm security:check                      ✓ release hygiene ok: 1460 files scanned
pnpm typecheck                           ✓
pnpm test                                ✓ 255 files / 1594 tests
git diff --check                         ✓
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.75-dev.1 (control=ok, broker=ok)
companion bundle verify                  ✓ 0.8.78-dev.1
runtime image manifest                   ✓ 10/10 present
release hygiene (tracked + generated)    ✓ 1604 files scanned
```

本地真实协议探针：

- 使用 `codex-acp@2.16.1` + `HostModelProxy` + mock Chat/MCP 服务，经 Aliyun `openai-chat` 路由验证：
  - catalog 的 `base_instructions` 为紧凑模板；Chat 上游仅收到一条合并后的 system 消息；
  - 紧凑模板不含 GPT-6 身份、channel 语义或不存在工具名；
  - `finish_reason=length` 与 `content_filter` 不再以 `end_turn` 静默成功；
  - legacy `function_call` 被映射为 Codex MCP 工具调用，工具结果返回后正常完成。

新增/更新回归覆盖：

- `apps/broker/tests/agent-model-proxy-config.spec.ts`：OpenAI native / Chat-only / 非 OpenAI / legacy 路由分流与 compact 禁止项；
- `packages/model-proxy/tests/protocol-adapters.spec.ts`：system/developer 合并、`finish_reason` 全映射、流式/非流式 legacy `function_call`；
- `apps/control-plane/tests/team-prompt-context.spec.ts`：角色隔离、关键语义与 prompt 长度预算；
- `apps/control-plane/tests/communication-delivery-worker.spec.ts`、`approval-routing-notifier.spec.ts`、`task-wait-service.spec.ts`、`team-tool-service.spec.ts`：缩短后的注入文案与关键字段；
- `packages/control/tests/task-runner.spec.ts`、`turn-completion-guard.spec.ts`：附件 untrusted-data、auto-continuation 长度与 `task.auto_continuation` 观测字段。

## 产物校验值

```text
sha256 core:                    c755ea76b90c6c1e6baf57488ad335698558f7c2bd5601d09ed0aec6ff80c5e4
bytes core:                     555298

sha256 companion:               7e6c36ac5969377dafbb4f70605d571b89fccfbdb11a77738838b85ed2671e01
bytes companion:                4521500

sha256 launcher:                7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:                 37987

sha256 companion manifest:      8d028b09f554da0283b4c4fa693a92b4c2b912e0a55e57228f23d8682029d759
bytes companion manifest:       1201

sha256 core manifest:           139b6a11090d61d34dbf91b82c59a6beb63fe531d8a574fc19ef80bc23af0133
bytes core manifest:            773

sha256 runtime images:          f4976d58423ded06b236bfafe9060c3d0ebf30bdac222631a173a8f6dcbc206e
bytes runtime images:           9115

sha256 install-companion.sh:    0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:   e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:            20261228141054
source commit:      1b0828e394d55feeb87319f2275c741ec41c9a96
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

- 本地构建与门禁通过：版本一致性、tracked release hygiene（1460 files）、第三方 notices、typecheck、完整测试（255 files / 1594 tests）、PWA build、dev release bundle、core bundle smoke、companion bundle verify、runtime image manifest（10/10）与生成产物 release hygiene（1604 files）均通过；
- GitHub fixed Release `dev` 资产、Pages dev 在线 manifest/bundle/launcher 与 GitHub Actions 结果待发布后复核。
