# 设计记录：Agent 命名显示与 no-subagent 文案

> 日期：2026-12-17 ｜ 状态：UI 文案调整已实施；Agent ID / displayName 展示方案待确认后实施

## 1. 本轮已实施的 UI 文案调整

### 1.1 去掉“无委派 worker”歧义

原字面只出现在 `apps/companion/sandbox-agent-recipes.mjs` 的 recipe label，但会通过
`recipe.label` 出现在：

- Sandboxes 创建页 recipe 下拉与 recipe 说明面板；
- Sandboxes 镜像构建/安装验证进度文案；
- Teams → 快速创建 Sandbox Agent 的 Runtime 模板下拉；
- Sandbox 卡片里的 Agent 安装工具面板。

问题：

- “无委派”容易被误解为 **SHE Team 委派也不可用**，但实际 `team_delegate_task`
  等 Team MCP 仍然保留；
- “worker”容易和独立的 Team 能力策略 `teamToolsPolicy=worker` 混淆；这些 recipe
  仍可被创建为 Coordinator-capable Agent。

已改为：

```text
Kimi Code ACP sidecar（no-subagent）
MiniMax Code ACP sidecar（standard）
MiniMax Code ACP sidecar（no-subagent）
```

并在 recipe notes 明确：`no-subagent` 仅禁用 harness 内置 subagent 派发工具，
不影响 SHE Team MCP 团队协作，也不改 system prompt、其它官方工具、compaction 或 modes。

同时把 Team 能力下拉措辞改为：

```text
Team worker · 仅回复 Coordinator / 读取自己的任务和消息
Team coordinator-capable · 完整 Team MCP，可被 Owner 选为 Coordinator
```

### 1.2 本轮未改的部分

Agent ID / displayName 的展示与字段命名属于身份模型讨论，待确认后再实施：

- 暂不把 Sandboxes 页的 `Agent ID` 字段改名；
- 暂不调整 Agents / Teams / Gateway 中 displayName 与 agentId 的主次展示；
- 暂不引入新的 slug / handle 字段。

## 2. 当前命名字段关系

| 字段 | 当前含义 | 可变性 | 用途 |
|---|---|---|---|
| `sandbox.name` | 容器与持久数据目录名 `sbx-...` | 不可变 | 容器/Docker/持久路径；Team 快捷创建当前生成 `sbx-team-<uuid8>` |
| `SandboxSpec.agentId` | 实际存 recipe id（如 `mcode-acp-no-subagent`） | 创建时固定 | sandbox 元数据 / recipe 关联；**不是**可路由 Agent ID |
| `AgentInstanceView.id` | `sandbox:<sandboxName>:<runtimeKind>` | 不可变 | Task、Team 成员、Connector、Gateway、命令、授权与审计的机器身份 |
| `AgentInstanceView.displayName` | 用户可读名称 | 可修改、可重复 | 人类识别与 AI prompt 展示；存储在 registration metadata 中 |

Teams 成员卡片目前大字显示 `displayName`，下面 `<code>` 是稳定 `agentId`，再下面
是 sandbox name。Sandboxes 创建页的 `Agent ID` 实际是 recipe id，因此命名混淆主要来自
这一处和 Agents 页“ID 主位、displayName 次位”的展示顺序。

## 3. 对 ID / displayName 方案的建议（待确认）

### 3.1 不新增 slug / handle

当前不需要第三个命名概念。理由：

- `agentId` 必须是不可变机器身份，用于授权、路由和历史引用；
- `displayName` 是可变的用户标签，不能作为身份；
- 再增加 slug/handle 会让创建、选择、重命名和 AI 工具调用都多一层映射；
- 中文自动转拼音存在多音字歧义，且会引入额外依赖和碰撞处理。

结论：保留 **稳定 `agentId` + 可变 `displayName`** 两个概念即可。

### 3.2 UI 建议

确认后可按以下方式调整：

1. **Sandboxes 创建页**
   - `名称` → `Sandbox 名（sbx-...，稳定标识，会进入 Agent ID）`
   - `Agent ID` → `Agent Recipe / Runtime Profile ID（模板元数据）`
   - 增加只读预览：`可路由 Agent ID：sandbox:<name>:<runtime>`
   - 可选增加 `displayName（用户给 worker agent 起的名字）` 字段。

2. **Teams 快捷创建**
   - `Agent 名称` → `displayName（用户给 worker agent 起的名字）`
   - 说明：可中文、可随时在 Agents 页重命名，不改变稳定 Agent ID。
   - 不增加 slug 输入框。

3. **Agents 页**
   - displayName 放主位，agentId 放次位并提供复制；
   - “重命名”明确为“修改 displayName”。

4. **Teams 成员卡片 / 选择器**
   - 卡片主标题显示 displayName，下面展示 agentId 与 sandbox；
   - 选择器存在重复 displayName 风险时，使用 `displayName (agentId)` 格式；
   - 不直接隐藏 agentId：CLI、命令、Gateway 和排障仍需稳定 ID。

5. **AI worker 上下文**
   - `team-prompt-context` 继续同时提供 `displayName | agentId | role`；
   - 面向人类回复用 displayName，工具调用与授权继续使用 agentId。

### 3.3 如果未来仍希望 ID 本身更易读

不建议把可变 displayName 塞入 `agentId`，也不建议靠自动拼音生成身份。若确有需求，
只优化**创建时生成的 sandboxName**：

- 由用户显式提供一个 ASCII `sandbox 标识`（可选）；
- 中文可提供拼音候选但允许用户修正，音节用 `-` 分隔；
- 追加短随机后缀防碰撞并截断长度；
- 最终仍保持 `sandbox:<sandboxName>:<kind>` 的现有解析与不可变语义。

这是可选增强，不是当前命名系统的必需项。
