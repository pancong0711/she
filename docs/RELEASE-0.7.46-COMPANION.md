# SHE companion 0.7.46（SHE App Shell）发布说明

> Release：`v0.7.46-companion.1`
> 日期：2026-11-30

## Thinking effort 单一语义

- Agents 模型配置不再同时显示 variant 和 effort 两个字段。
- 统一为单个 `Thinking effort` 控件。
- 保存规则：
  - 当前模型声明了 variants，且选择值匹配 variant：保存为 `modelVariant`；
  - 否则保存为 `modelEffort` fallback。
- Worker Settings 的对应字段也改名为 `Thinking effort`。

## Host credential store

新增 workspace package：

```text
@she/credential-store
```

新增 CLI：

```sh
printf '%s' "$OPENAI_API_KEY" | \
  she credential set openai-main --provider openai --label "OpenAI main"

she credential list --json
she credential remove openai-main
```

安全属性：

- 默认 `$SHE_CONFIG_HOME/credentials`；
- 目录 0700，文件 0600；
- atomic write；
- 拒绝 symlink credential 文件；
- `list` 不返回 secret；
- CLI 不从 argv 读取 secret；
- TTY 输入关闭回显。

## 设计记录

- 新增 `docs/CREDENTIAL-STORE.md`；
- 更新 `docs/ADR-0006-model-credential-boundary.md`；
- 更新 `docs/CLI.md`；
- 更新 `docs/SANDBOX-AGENT-CONFIG.md`。

## 边界说明

本阶段只是宿主侧 credential store。sandbox 尚未自动通过 host model proxy 使用这些 credentail；真实 provider key 仍不应以 raw 形式注入 sandbox。

## 验证

```text
tsc -b                         ✓
vue-tsc --noEmit               ✓
Vitest                         ✓ 58 files / 245 tests
PWA production build           ✓
Companion bundle               ✓
```
