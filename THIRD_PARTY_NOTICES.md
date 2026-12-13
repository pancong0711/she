# Third-Party Notices

SHE 本身使用 MIT License，见 [LICENSE](LICENSE)。

本文件记录 SHE 直接依赖、随项目安装的 npm 包，以及 sandbox recipe 会安装的第三方 Agent/服务。目的是：

- 尊重上游作者和维护者；
- 明确 SHE 不声称拥有或官方代表这些第三方项目；
- 为发布、镜像构建和再分发提供可追溯的许可证与来源清单。

> 本文件由 `scripts/generate-third-party-notices.mjs` 基于本地 `package.json`、`pnpm-lock.yaml` 和已安装包元数据生成。
> 生成日期：2026-12-13。
> 作者字段优先使用包元数据中的 `author` / `maintainers`；两者都缺失时回退到源码仓库 owner，并明确标注。
> 这是工程归因清单，不构成法律意见。发布前仍应对许可证义务做最终法务确认。

## 1. SHE 直接外部依赖

| SHE workspace | Package | 声明版本 | 解析版本 | License | 作者/维护者 | 源码仓库 |
| --- | --- | --- | --- | --- | --- | --- |
| @deepseek-ai/dsh<br>qwen-code<br>@qwen-code/qwen-code<br>@local/dsh-acp-bridge | @agentclientprotocol/sdk | 1.4.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/qwen-code | @alcalzone/ansi-tokenize | ^0.3.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @alicloud-emas/httpdns | ^1.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @anthropic-ai/sdk | ^0.81.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| sites-google-oidc-example | @auth/core | 0.41.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | @base-ui/react | ^1.7.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @bufbuild/protobuf | ^2.11.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @cfworker/json-schema | ^4.1.6 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | @commander-js/extra-typings | ^14.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qoder-ai/qodercli<br>@qodercn-ai/qoderclicn | @crosscopy/clipboard | 0.3.6 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>feishu4dsh<br>@fastagent-sh/harness-dsh<br>@linxin666/dsh-remote-bridge | @deepseek-ai/cordis | ~4.1.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@local/dsh-acp-bridge | @deepseek-ai/cordis-plugin-include | ~1.1.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/cordis-plugin-loader | ~1.1.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/cordis-plugin-timer | ~1.2.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| feishu4dsh | @deepseek-ai/cosmokit | ^1.8.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-acp | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-acp-app | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@local/dsh-acp-bridge<br>@fastagent-sh/harness-dsh | @deepseek-ai/dsh-agent | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-agent-instructions | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@fastagent-sh/harness-dsh | @deepseek-ai/dsh-agent-loop | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-agent-loop-testkit | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@local/dsh-acp-bridge | @deepseek-ai/dsh-agent-preset | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-agent-preset-registry | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-agent-team | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-agent-tool-presentation | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @linxin666/dsh-remote-bridge | @deepseek-ai/dsh-api-gateway | ^0.2.3-alpha.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-api-session-controller | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@local/dsh-acp-bridge | @deepseek-ai/dsh-app-boot | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-atomic-write | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-attachment | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-attachment-local | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@local/dsh-acp-bridge | @deepseek-ai/dsh-base | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-bash-local | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-brand | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge<br>@linxin666/dsh-remote-bridge | @deepseek-ai/dsh-client-locale | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-client-ui-agent-preset | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-client-ui-conversation | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-client-ui-cordis | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @linxin666/dsh-remote-bridge | @deepseek-ai/dsh-client-ui-primitives | ^0.2.3-alpha.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge<br>@linxin666/dsh-remote-bridge | @deepseek-ai/dsh-client-ui-renderer | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge<br>@linxin666/dsh-remote-bridge | @deepseek-ai/dsh-client-ui-sidebar | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge<br>@linxin666/dsh-remote-bridge | @deepseek-ai/dsh-client-ui-slots | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-client-ui-workspace | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-cmdline | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-command-compact | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-command-goal | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-compaction-basic | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-compaction-tool-result-pruner | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-cordis-client-runner | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-credentials-local | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-cua-bundle | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-deepseek-chat-import | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-deepseek-llm-api-extensions | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-experimental-auto-review | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-experimental-badge-skill-bundle | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-experimental-cot-translation-bundle | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-experimental-forge-bundle | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-experimental-inspector-profile | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-experimental-liveshare | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-experimental-plugin-market-bundle | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-experimental-ptc-runtime-python | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-experimental-ralph-bundle | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-experimental-session-search | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-experimental-session-titles-bundle | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-experimental-terminal-bundle | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-experimental-tool-worktree | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-experimental-voice-input-bundle | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-fs-local | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-fs-observation-policy | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-fs-sandbox | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-goal | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-goal-round-driver | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-headless | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-hmr | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-home-paths | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-hooks-claude-code | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-hooks-codex | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-mobile-plugin | @deepseek-ai/dsh-host-directory-picker-browse | ^0.2.1-rc.3 \|\| ^0.2.2-rc.1 \|\| ^0.2.3-alpha.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-host-frontend-static | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@linxin666/dsh-remote-bridge | @deepseek-ai/dsh-host-webserver | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-http-proxy | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-jobs-local | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-launch-environment | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@local/dsh-acp-bridge<br>@fastagent-sh/harness-dsh | @deepseek-ai/dsh-llm | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-llm-deepseek | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-llm-deepseek-account | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-llm-deepseek-api-key | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-llm-mock-server | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-llm-pi-ai | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-llm-replay | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-loader-smoke | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-mcp-client | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-mcp-resources | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-official-bundles | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-package-manifest | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-persona | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-personalized-recommendations | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-plan-mode | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-plugin-manager | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-plugin-package-inventory-deepseek | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-pwsh-local | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-pwsh-sandbox | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-sandbox-local | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-sandbox-policy | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-schedule | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-scope | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-sdk-app | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-sdk-client | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-sdk-minimal | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@local/dsh-acp-bridge<br>@fastagent-sh/harness-dsh<br>@linxin666/dsh-remote-bridge | @deepseek-ai/dsh-session | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-session-checkpoint-policy | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-session-format | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-session-log-deepseek | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @fastagent-sh/harness-dsh | @deepseek-ai/dsh-session-persistence | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-session-persistence-jsonl | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@local/dsh-acp-bridge<br>@fastagent-sh/harness-dsh | @deepseek-ai/dsh-session-projection | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-session-query | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-session-reference | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-session-title | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-settings | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-shell-env | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-skill | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-skill-badge | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-skill-filesystem | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-skill-office | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-storage-domain | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-subagent | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-subagent-fork-in-process | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-subagent-spawn-in-process | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-subprocess | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-subprocess-local | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@local/dsh-acp-bridge<br>@fastagent-sh/harness-dsh | @deepseek-ai/dsh-system-prompt | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-terminal | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-terminal-bash | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-time-context | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tmux-context | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-token-meter | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-agent-team | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>dsh-mobile-plugin | @deepseek-ai/dsh-tool-ask-user | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-bash | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-bash-persistent | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-cordis | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @fastagent-sh/harness-dsh | @deepseek-ai/dsh-tool-executor-native | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-fs | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-fs-search | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-goal | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-jobs | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>dsh-mobile-plugin | @deepseek-ai/dsh-tool-present | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-pwsh | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-pwsh-persistent | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-ralph | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-schedule | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-skill | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-str-replace-editor | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-subagent | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-subagent-control | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-testkit | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-todo | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-web | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-workflow | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-tool-workspace-dependencies | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@local/dsh-acp-bridge<br>@fastagent-sh/harness-dsh<br>@linxin666/dsh-remote-bridge | @deepseek-ai/dsh-tools | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge<br>@linxin666/dsh-remote-bridge | @deepseek-ai/dsh-typert-protocol | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@local/dsh-acp-bridge<br>@linxin666/dsh-remote-bridge | @deepseek-ai/dsh-user-approval | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-util-values | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-web-app | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-webhook | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-webhook-github | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | @deepseek-ai/dsh-workflow-ptc | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-working-directory | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @local/dsh-acp-bridge | @deepseek-ai/dsh-workspace | 0.2.2-rc.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>feishu4dsh<br>@local/dsh-acp-bridge | @deepseek-ai/schemastery | ~3.19.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @fastagent-sh/harness-dsh | @earendil-works/pi-ai | 1.7.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @opencode/client | @effect/platform-node | 4.1.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @fastagent-sh/harness-dsh | @fastagent-sh/client | ^0.41.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/core<br>@qwen-code/resource | @google/genai | 1.30.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | @hookform/resolvers | ^5.7.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @iarna/toml | ^2.2.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| feishu4dsh | @larksuiteoapi/node-sdk | ^1.73.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @lvce-editor/ripgrep | @lvce-editor/verror | ^1.6.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @lydell/node-pty | 1.1.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @opencode/client | @modelcontextprotocol/client | 2.4.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/core<br>dsh-as-mcp-server | @modelcontextprotocol/sdk | ^1.29.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | @octokit/rest | ^22.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-opencode-client | @opencode/client | 2.4.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @opencode/client | @opencode/httpapi-codegen | 2.4.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @opencode/client | @opencode/protocol | 2.4.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @opencode/client | @opencode/schema | 2.4.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @opentelemetry/api | ^1.9.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @opentelemetry/api-logs | ^0.211.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @opentelemetry/exporter-logs-otlp-http | ^0.211.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @opentelemetry/resources | ^2.5.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @opentelemetry/sdk-logs | ^0.211.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qoder-ai/qodercli | @qoder-ai/qodercli-ripgrep-darwin-arm64 | 1.1.106 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qoder-ai/qodercli | @qoder-ai/qodercli-ripgrep-darwin-x64 | 1.1.106 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qoder-ai/qodercli | @qoder-ai/qodercli-ripgrep-linux-arm64 | 1.1.106 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qoder-ai/qodercli | @qoder-ai/qodercli-ripgrep-linux-x64 | 1.1.106 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qoder-ai/qodercli | @qoder-ai/qodercli-ripgrep-win32-arm64 | 1.1.106 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qoder-ai/qodercli | @qoder-ai/qodercli-ripgrep-win32-x64 | 1.1.106 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qodercn-ai/qoderclicn | @qodercn-ai/qoderclicn-ripgrep-darwin-arm64 | 1.1.106 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qodercn-ai/qoderclicn | @qodercn-ai/qoderclicn-ripgrep-darwin-x64 | 1.1.106 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qodercn-ai/qoderclicn | @qodercn-ai/qoderclicn-ripgrep-linux-arm64 | 1.1.106 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qodercn-ai/qoderclicn | @qodercn-ai/qoderclicn-ripgrep-linux-x64 | 1.1.106 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qodercn-ai/qoderclicn | @qodercn-ai/qoderclicn-ripgrep-win32-arm64 | 1.1.106 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qodercn-ai/qoderclicn | @qodercn-ai/qoderclicn-ripgrep-win32-x64 | 1.1.106 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/qwen-code | @qwen-code/core | file:packages/core | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @qwen-code/resource | file:../resource | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | @shadcn/react | ^0.3.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core<br>@qoder-ai/qodercli<br>@qodercn-ai/qoderclicn | @silvia-odwyer/photon-node | 0.3.4 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | @tailwindcss/postcss | 4.2.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @linxin666/dsh-remote-bridge | @testing-library/dom | ^10.4.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @linxin666/dsh-remote-bridge | @testing-library/react | ^16.3.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @opencode/client | @tsconfig/bun | 1.0.9 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @opencode/client | @types/bun | 1.4.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | @types/command-exists | ^1.2.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @types/fast-levenshtein | ^0.0.4 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @lvce-editor/ripgrep | @types/fs-extra | ^11.0.4 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | @types/hast | ^3.0.4 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @types/html-to-text | ^9.0.4 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @lvce-editor/ripgrep | @types/jest | ^29.5.14 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@qwen-code/core<br>@qwen-code/resource | @types/js-yaml | ^4.0.9 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @types/json-stable-stringify | ^1.1.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | @types/lodash-es | ^4.17.12 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | @types/marked | ^5.0.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | @types/mime-types | ^3.0.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | @types/minimatch | ^5.1.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | @types/mock-fs | ^4.13.4 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-web-service<br>feishu4dsh<br>@qwen-code/qwen-code<br>@qwen-code/core<br>@lvce-editor/ripgrep<br>@local/dsh-acp-bridge<br>@linxin666/dsh-remote-bridge<br>qoder-site-react-starter<br>she | @types/node | ^24.13.3 | 22.20.5 | MIT | DefinitelyTyped/DefinitelyTyped（仓库 owner；包元数据未声明作者） | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @qwen-code/core | @types/picomatch | ^4.0.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | @types/prompts | ^2.4.9 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | @types/proper-lockfile | ^4.1.4 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | @types/qrcode | ^1.5.6 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/qwen-code<br>@linxin666/dsh-remote-bridge<br>qoder-site-react-starter | @types/react | ^19.2.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@linxin666/dsh-remote-bridge<br>qoder-site-react-starter | @types/react-dom | ^19.2.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/core | @types/semver | ^7.7.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/qwen-code | @types/shell-quote | ^1.7.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | @types/turndown | ^5.0.6 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>qwen-code<br>@qwen-code/qwen-code | @types/ws | 8.18.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | @types/yauzl | ^3.4.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @opencode/client | @typescript/native | npm:typescript@7.1.0-beta | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | @vitejs/plugin-react | 6.0.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @she/pwa | @vitejs/plugin-vue | ^6.0.11 | 6.0.11 | MIT | Evan You | https://github.com/vitejs/vite-plugin-vue |
| qwen-code | @vitest/coverage-v8 | ^3.2.7 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/core | @xterm/headless | ^5.5.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | acorn | ^8.15.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@qwen-code/core | ajv | ^8.20.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | ajv-formats | ^3.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | ansi-escapes | ^7.3.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | ansi-regex | ^6.2.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | auto-bind | ^5.0.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/qwen-code | bidi-js | ^1.0.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-mobile-plugin | bonjour-service | 1.4.4 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | chalk | ^4.1.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | chardet | ^2.1.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core<br>@qwen-code/resource | chokidar | ^4.0.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | class-variance-authority | 0.7.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | cli-boxes | ^4.0.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | cli-spinners | ^2.9.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | clipboardy | ~5.2.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @linxin666/dsh-remote-bridge | cloudflared | ^0.7.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | clsx | 2.1.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | cmdk | ^1.1.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | color-convert | ^2.0.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | command-exists | ^1.2.9 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | commander | ^15.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/resource | comment-json | ^4.2.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | cross-env | ^7.0.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | date-fns | ^4.4.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/core | diff | ^8.0.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| feishu4dsh | dingtalk-stream | 2.1.6-beta.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | domexception | ^4.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/resource | dotenv | ^17.1.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | dotenv-expand | ^12.0.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-mobile-plugin | dsh-mobile-shell-darwin-arm64 | 0.1.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-mobile-plugin | dsh-mobile-shell-darwin-x64 | 0.1.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-mobile-plugin | dsh-mobile-shell-linux-arm64 | 0.1.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-mobile-plugin | dsh-mobile-shell-linux-x64 | 0.1.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-mobile-plugin | dsh-mobile-shell-win32-x64 | 0.1.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-mobile-plugin | dsh-mobile-tailcat-darwin-arm64 | 1.1.7 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-mobile-plugin | dsh-mobile-tailcat-darwin-x64 | 1.1.7 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-mobile-plugin | dsh-mobile-tailcat-linux-arm64 | 1.1.7 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-mobile-plugin | dsh-mobile-tailcat-linux-x64 | 1.1.7 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-mobile-plugin | dsh-mobile-tailcat-win32-arm64 | 1.1.7 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-mobile-plugin | dsh-mobile-tailcat-win32-x64 | 1.1.7 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @opencode/client | effect | 4.1.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | embla-carousel-react | ^8.6.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | emoji-regex | ^10.6.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@local/dsh-acp-bridge<br>sites-google-oidc-example<br>she | esbuild | ^0.25.0 | 0.28.2 | MIT | evanw/esbuild（仓库 owner；包元数据未声明作者） | https://github.com/evanw/esbuild |
| qwen-code | esbuild-plugin-wasm | ^1.1.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | eslint-plugin-import | ^2.32.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@qwen-code/qwen-code<br>@lvce-editor/ripgrep | execa | ^10.0.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | fast-levenshtein | ^2.0.6 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | fdir | ^6.4.6 | 6.5.0 | MIT | thecodrr | https://github.com/thecodrr/fdir |
| @qwen-code/core | fflate | ^0.8.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @lvce-editor/ripgrep | fs-extra | ^11.3.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/core | fzf | ^0.5.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | get-east-asian-width | ^1.5.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/qwen-code<br>@qwen-code/core | glob | ^12.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @lvce-editor/ripgrep | got | ^14.4.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | highlight.js | ^11.11.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | html-to-text | ^9.0.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | https-proxy-agent | ^7.0.6 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | ignore | ^7.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/qwen-code | ink | file:packages/ink-shim | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | ink-gradient | ^3.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | ink-spinner | ^5.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | input-otp | ^1.4.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | ipaddr.js | ^1.9.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @lvce-editor/ripgrep | jest | ^29.7.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| sites-google-oidc-example | jose | 6.2.12 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@qwen-code/core<br>@qwen-code/resource | js-yaml | ^4.3.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @linxin666/dsh-remote-bridge | jsdom | 29.1.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | json | ^11.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | json-stable-stringify | ^1.3.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/core | jsonc-parser | ^3.3.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/core | jszip | ^3.10.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/core | keytar | ^7.9.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/qwen-code | latest-version | ^9.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/qwen-code | lodash-es | ^4.18.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | lovely-mermaid | 0.3.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | lowlight | ^3.3.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | lru-cache | ^10.4.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | lucide-react | ^1.31.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/core | marked | ^17.0.6 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | memfs | ^4.42.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | mime | 4.0.7 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/qwen-code<br>@qwen-code/core | mnemonist | ^0.40.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | mock-fs | ^5.5.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/core | msw | ^2.10.4 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh | node-addon-require-builtin | ^0.1.9 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | node-fetch-native | ^1.6.7 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | npm-run-all | ^4.1.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/core | open | ^10.1.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | openai | ^6.49.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | oxlint | 1.78.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | oxlint-plugin-eslint | 1.78.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | oxlint-tsgolint | 7.0.2001 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | patch-package | 8.0.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @lvce-editor/ripgrep | path-exists | ^5.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | picomatch | ^4.0.1 | 4.0.7 | MIT | Jon Schlinkert | https://github.com/micromatch/picomatch |
| qwen-code<br>@lvce-editor/ripgrep | prettier | 3.6.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | prompts | ^2.4.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/qwen-code<br>@qwen-code/core<br>@qwen-code/resource | proper-lockfile | ^4.1.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | protobufjs | ^7.5.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | punycode | ^2.3.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>dsh-mobile-plugin | qrcode | ^1.5.4 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @linxin666/dsh-remote-bridge | qrcode.react | ^4.2.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | quickjs-wasi | 3.6.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | radix-ui | ^1.6.7 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@linxin666/dsh-remote-bridge<br>qoder-site-react-starter | react | ^19.2.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | react-day-picker | ^10.0.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | react-devtools-core | ^7.0.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@linxin666/dsh-remote-bridge<br>qoder-site-react-starter | react-dom | ^19.2.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | react-hook-form | ^7.85.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | react-reconciler | ^0.32.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | react-resizable-panels | ^4.12.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/core | read-package-up | ^11.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | recharts | ^3.8.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | resedit | ^3.0.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/qwen-code<br>@qwen-code/core | semver | ^7.7.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core<br>@qoder-ai/qodercli<br>@qodercn-ai/qoderclicn | sharp | ^0.34.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/core | shell-quote | ^1.11.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | signal-exit | ^4.1.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/qwen-code<br>@qwen-code/core | simple-git | ^3.28.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @opencode/client | solid-js | 1.9.17 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | sonner | ^2.0.8 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/core | string-width | ^8.1.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@qwen-code/qwen-code<br>@qwen-code/core | strip-ansi | ^7.1.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/core<br>@qwen-code/resource | strip-json-comments | ^3.1.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | systeminformation | ^5.25.11 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | tailwind-merge | 3.6.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | tailwindcss | 4.2.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | tar | ^7.5.8 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @lvce-editor/ripgrep | tempy | ^3.1.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | tinygradient | ^1.1.5 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | tree-kill | ^1.2.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | tree-sitter-bash | ^0.25.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | ts-prune | ^0.10.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @linxin666/dsh-remote-bridge | tsdown | ^0.22.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code<br>@local/dsh-acp-bridge | tsx | ^4.20.3 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | turndown | ^7.2.4 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | tw-animate-css | ^1.4.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-web-service<br>feishu4dsh<br>qwen-code<br>@lvce-editor/ripgrep<br>@local/dsh-acp-bridge<br>@linxin666/dsh-remote-bridge<br>qoder-site-react-starter<br>she | typescript | ^5.9.0 | 5.9.2 | Apache-2.0 | Microsoft Corp. | https://github.com/microsoft/TypeScript |
| @qwen-code/qwen-code<br>@qwen-code/core | undici | 7.29.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qwen-code | usehooks-ts | ^3.1.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | uuid | ^13.0.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter | vaul | ^1.1.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| qoder-site-react-starter<br>@she/pwa | vite | 8.0.16 | 8.3.8 | MIT | Evan You | https://github.com/vitejs/vite |
| feishu4dsh<br>qwen-code<br>@qwen-code/qwen-code<br>@qwen-code/core<br>@local/dsh-acp-bridge<br>@linxin666/dsh-remote-bridge<br>she | vitest | ^4.1.0 | 4.1.12 | MIT | Anthony Fu | https://github.com/vitest-dev/vitest |
| @she/pwa | vue | ^3.5.46 | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @she/pwa | vue-tsc | ^3.3.14 | 3.3.14 | MIT | vuejs/language-tools（仓库 owner；包元数据未声明作者） | https://github.com/vuejs/language-tools |
| @qwen-code/core | web-tree-sitter | ^0.25.10 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @deepseek-ai/dsh<br>@qwen-code/qwen-code<br>dsh-mobile-plugin<br>@she/agent-opencode | ws | 8.21.3 | 8.23.1 | MIT | Einar Otto Stangvik | https://github.com/websockets/ws |
| @lvce-editor/ripgrep | xdg-basedir | ^5.1.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| dsh-mobile-plugin<br>@linxin666/dsh-remote-bridge<br>@she/broker | yaml | 2.9.1 | 2.8.1 | ISC | Eemeli Aro | https://github.com/eemeli/yaml |
| qwen-code | yargs | ^17.7.2 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/core | yauzl | 3.4.0 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code | yoga-layout | ~3.2.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |
| @qwen-code/qwen-code<br>@qwen-code/core<br>@qwen-code/resource<br>@local/dsh-acp-bridge<br>qoder-site-react-starter<br>@she/agent-qoder | zod | ^3.25.76 | 4.6.7 | MIT | Colin McDonnell | https://github.com/colinhacks/zod |
| @qwen-code/core | zod-to-json-schema | ^3.25.1 | 未记录 | 未安装/未解析 | 未安装/未解析 |  |

## 2. Sandbox recipe 安装的第三方 Agent / 服务

这些包默认不进入 SHE 主进程依赖树，但会在用户创建 sandbox 或构建 agent 镜像时安装。对应镜像的再分发必须保留其许可证与版权声明。

| Package | 固定版本 | License | 作者/维护者 | 源码仓库 | 用途 |
| --- | --- | --- | --- | --- | --- |
| @opencode/cli | 2.4.2 | MIT | thdxr / OpenCode contributors | https://github.com/anomalyco/opencode | 可选 OpenCode sandbox recipe |
| @deepseek-ai/dsh | 0.2.2-rc.5 | MIT | DeepSeek AI；npm maintainers: imccyu、tianyicui-deepseek | https://github.com/deepseek-ai/deepseek-harness | dsh command / dsh-web recipe |
| pnpm | 11.22.0 | MIT | zkochan、pnpm contributors | https://github.com/pnpm/pnpm | dsh-web recipe 安装 dsh-web-service 时使用 |
| dsh-web-service | 0.8.1 | BSD-3-Clause | toddpan（潘祖继） | https://github.com/toddpan/dsh-webapi | dsh-web recipe 的 HTTP/SSE 服务；社区插件 |
| hermes-agent | 0.23.4 | MIT | wyrtensi | https://github.com/wyrtensi/hermes-agent-npm | 可选 Hermes sandbox recipe |
| @mariozechner/pi-coding-agent | 0.73.1 | MIT | Mario Zechner 等 Pi contributors | https://github.com/badlogic/pi-mono | 可选 Pi sandbox recipe |
| @moonshot-ai/kimi-code | 2.8.1 | MIT | Moonshot AI；npm maintainers: chante、yangruizeng、bigeagle | https://github.com/MoonshotAI/kimi-code | 可选 Kimi Code sandbox recipe |
| @qwen-code/qwen-code | 0.29.1 | Apache-2.0 | QwenLM / Qwen Code maintainers | https://github.com/QwenLM/qwen-code | 可选 Qwen Code sandbox recipe；npm 包元数据未声明 license，以仓库为准 |
| zcode-acp-server | 0.98.0 | Apache-2.0 | william0wang / ZCode ACP Server Contributors | https://github.com/william0wang/zcode-acp | 可选 ZCode ACP bridge recipe |

## 3. 传递依赖归因清单

以下为当前 lockfile / 本地安装树中的传递依赖快照（不含 `@she/*` workspace 包）。开发依赖也列在表中，因为构建和发布的二进制/前端产物可能包含它们。

| Package | Version | License | 作者/维护者 | 源码仓库 |
| --- | --- | --- | --- | --- |
| @babel/helper-string-parser | 7.29.15 | MIT | The Babel Team | https://github.com/babel/babel |
| @babel/helper-validator-identifier | 7.29.7 | MIT | The Babel Team | https://github.com/babel/babel |
| @babel/parser | 7.29.15 | MIT | The Babel Team | https://github.com/babel/babel |
| @babel/types | 7.29.15 | MIT | The Babel Team | https://github.com/babel/babel |
| @esbuild/linux-x64 | 0.28.2 | MIT | evanw/esbuild（仓库 owner；包元数据未声明作者） | https://github.com/evanw/esbuild |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT | Justin Ridgewell | https://github.com/jridgewell/sourcemaps |
| @oxc-project/types | 0.156.0 | MIT | Boshen and oxc contributors | https://github.com/oxc-project/oxc |
| @rolldown/binding-linux-x64-gnu | 1.2.19 | MIT | rolldown/rolldown（仓库 owner；包元数据未声明作者） | https://github.com/rolldown/rolldown |
| @rolldown/pluginutils | 1.1.1 | MIT | rolldown/plugins（仓库 owner；包元数据未声明作者） | https://github.com/rolldown/plugins |
| @standard-schema/spec | 1.1.0 | MIT | Colin McDonnell | https://github.com/standard-schema/standard-schema |
| @types/chai | 5.2.3 | MIT | DefinitelyTyped/DefinitelyTyped（仓库 owner；包元数据未声明作者） | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/deep-eql | 4.0.2 | MIT | DefinitelyTyped/DefinitelyTyped（仓库 owner；包元数据未声明作者） | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/estree | 1.0.10 | MIT | DefinitelyTyped/DefinitelyTyped（仓库 owner；包元数据未声明作者） | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/node | 22.20.5 | MIT | DefinitelyTyped/DefinitelyTyped（仓库 owner；包元数据未声明作者） | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @vitejs/plugin-vue | 6.0.11 | MIT | Evan You | https://github.com/vitejs/vite-plugin-vue |
| @vitest/expect | 4.1.12 | MIT | vitest-dev/vitest（仓库 owner；包元数据未声明作者） | https://github.com/vitest-dev/vitest |
| @vitest/mocker | 4.1.12 | MIT | vitest-dev/vitest（仓库 owner；包元数据未声明作者） | https://github.com/vitest-dev/vitest |
| @vitest/pretty-format | 4.1.12 | MIT | vitest-dev/vitest（仓库 owner；包元数据未声明作者） | https://github.com/vitest-dev/vitest |
| @vitest/runner | 4.1.12 | MIT | vitest-dev/vitest（仓库 owner；包元数据未声明作者） | https://github.com/vitest-dev/vitest |
| @vitest/snapshot | 4.1.12 | MIT | vitest-dev/vitest（仓库 owner；包元数据未声明作者） | https://github.com/vitest-dev/vitest |
| @vitest/spy | 4.1.12 | MIT | vitest-dev/vitest（仓库 owner；包元数据未声明作者） | https://github.com/vitest-dev/vitest |
| @vitest/utils | 4.1.12 | MIT | vitest-dev/vitest（仓库 owner；包元数据未声明作者） | https://github.com/vitest-dev/vitest |
| @volar/language-core | 2.4.30 | MIT | volarjs/volar.js（仓库 owner；包元数据未声明作者） | https://github.com/volarjs/volar.js |
| @volar/language-service | 2.4.30 | MIT | volarjs/volar.js（仓库 owner；包元数据未声明作者） | https://github.com/volarjs/volar.js |
| @volar/source-map | 2.4.30 | MIT | volarjs/volar.js（仓库 owner；包元数据未声明作者） | https://github.com/volarjs/volar.js |
| @volar/typescript | 2.4.30 | MIT | volarjs/volar.js（仓库 owner；包元数据未声明作者） | https://github.com/volarjs/volar.js |
| @vue/compiler-core | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/compiler-dom | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/compiler-sfc | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/compiler-ssr | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/language-core | 3.3.14 | MIT | vuejs/language-tools（仓库 owner；包元数据未声明作者） | https://github.com/vuejs/language-tools |
| @vue/reactivity | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/runtime-core | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/runtime-dom | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/server-renderer | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| @vue/shared | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| alien-signals | 3.2.1 | MIT | stackblitz/alien-signals（仓库 owner；包元数据未声明作者） | https://github.com/stackblitz/alien-signals |
| assertion-error | 2.0.1 | MIT | Jake Luer | https://github.com/git@github.com:chaijs/assertion-error |
| chai | 6.3.0 | MIT | Jake Luer | https://github.com/chaijs/chai |
| convert-source-map | 2.0.0 | MIT | Thorsten Lorenz | https://github.com/thlorenz/convert-source-map |
| csstype | 3.2.4 | MIT | Fredrik Nicol | https://github.com/frenic/csstype |
| detect-libc | 2.1.2 | Apache-2.0 | Lovell Fuller | https://github.com/lovell/detect-libc |
| entities | 7.0.1 | BSD-2-Clause | Felix Boehm | https://github.com/fb55/entities |
| es-module-lexer | 2.3.2 | MIT | Guy Bedford | https://github.com/guybedford/es-module-lexer |
| esbuild | 0.28.2 | MIT | evanw/esbuild（仓库 owner；包元数据未声明作者） | https://github.com/evanw/esbuild |
| estree-walker | 2.0.2 | MIT | Rich Harris | https://github.com/Rich-Harris/estree-walker |
| estree-walker | 3.0.3 | MIT | Rich Harris | https://github.com/Rich-Harris/estree-walker |
| expect-type | 1.4.0 | Apache-2.0 | mmkal/expect-type（仓库 owner；包元数据未声明作者） | https://github.com/mmkal/expect-type |
| fdir | 6.5.0 | MIT | thecodrr | https://github.com/thecodrr/fdir |
| lightningcss-linux-x64-gnu | 1.33.0 | MPL-2.0 | parcel-bundler/lightningcss（仓库 owner；包元数据未声明作者） | https://github.com/parcel-bundler/lightningcss |
| lightningcss | 1.33.0 | MPL-2.0 | parcel-bundler/lightningcss（仓库 owner；包元数据未声明作者） | https://github.com/parcel-bundler/lightningcss |
| magic-string | 0.30.21 | MIT | Rich Harris | https://github.com/Rich-Harris/magic-string |
| muggle-string | 0.4.1 | MIT | johnsoncodehk/muggle-string（仓库 owner；包元数据未声明作者） | https://github.com/johnsoncodehk/muggle-string |
| nanoid | 3.3.20 | MIT | Andrey Sitnik | https://github.com/ai/nanoid |
| obug | 2.2.1 | MIT | Kevin Deng | https://github.com/sxzz/obug |
| path-browserify | 1.0.1 | MIT | James Halliday | https://github.com/browserify/path-browserify |
| pathe | 2.0.3 | MIT | unjs/pathe（仓库 owner；包元数据未声明作者） | https://github.com/unjs/pathe |
| picocolors | 1.1.1 | ISC | Alexey Raspopov | https://github.com/alexeyraspopov/picocolors |
| picomatch | 4.0.7 | MIT | Jon Schlinkert | https://github.com/micromatch/picomatch |
| postcss | 8.5.33 | MIT | Andrey Sitnik | https://github.com/postcss/postcss |
| rolldown | 1.2.19 | MIT | rolldown/rolldown（仓库 owner；包元数据未声明作者） | https://github.com/rolldown/rolldown |
| siginfo | 2.0.0 | ISC | Emil Bay | https://github.com/emilbayes/siginfo |
| source-map-js | 1.2.4 | BSD-3-Clause | Valentin 7rulnik Semirulnik | https://github.com/7rulnik/source-map-js |
| stackback | 0.0.2 | MIT | Roman Shtylman | https://github.com/shtylman/node-stackback |
| std-env | 4.3.0 | MIT | unjs/std-env（仓库 owner；包元数据未声明作者） | https://github.com/unjs/std-env |
| tinybench | 2.9.0 | MIT | tinylibs/tinybench（仓库 owner；包元数据未声明作者） | https://github.com/tinylibs/tinybench |
| tinyexec | 1.3.1 | MIT | James Garbutt | https://github.com/tinylibs/tinyexec |
| tinyglobby | 0.2.17 | MIT | Superchupu | https://github.com/SuperchupuDev/tinyglobby |
| tinyrainbow | 3.2.0 | MIT | tinylibs/tinyrainbow（仓库 owner；包元数据未声明作者） | https://github.com/tinylibs/tinyrainbow |
| typescript | 5.9.2 | Apache-2.0 | Microsoft Corp. | https://github.com/microsoft/TypeScript |
| undici-types | 6.21.0 | MIT | nodejs/undici（仓库 owner；包元数据未声明作者） | https://github.com/nodejs/undici |
| vite | 8.3.8 | MIT | Evan You | https://github.com/vitejs/vite |
| vitest | 4.1.12 | MIT | Anthony Fu | https://github.com/vitest-dev/vitest |
| vscode-jsonrpc | 10.0.1 | MIT | Microsoft Corporation | https://github.com/Microsoft/vscode-languageserver-node |
| vscode-languageserver-protocol | 3.18.6 | MIT | Microsoft Corporation | https://github.com/Microsoft/vscode-languageserver-node |
| vscode-languageserver-textdocument | 1.0.16 | MIT | Microsoft Corporation | https://github.com/Microsoft/vscode-languageserver-node |
| vscode-languageserver-types | 3.18.6 | MIT | Microsoft Corporation | https://github.com/Microsoft/vscode-languageserver-node |
| vscode-uri | 3.2.0 | MIT | Microsoft | https://github.com/microsoft/vscode-uri |
| vue-tsc | 3.3.14 | MIT | vuejs/language-tools（仓库 owner；包元数据未声明作者） | https://github.com/vuejs/language-tools |
| vue | 3.5.46 | MIT | Evan You | https://github.com/vuejs/core |
| why-is-node-running | 2.3.0 | MIT | Mathias Buus (@mafintosh) | https://github.com/mafintosh/why-is-node-running |
| ws | 8.23.1 | MIT | Einar Otto Stangvik | https://github.com/websockets/ws |
| yaml | 2.8.1 | ISC | Eemeli Aro | https://github.com/eemeli/yaml |
| zod | 4.6.7 | MIT | Colin McDonnell | https://github.com/colinhacks/zod |

## 4. 特别说明

- `dsh-web-service` 使用 BSD-3-Clause：允许商业使用和修改，但要求保留版权/许可证文本，并禁止用作者名义为衍生产品背书。SHE 将其作为可选社区插件集成，不代表 DeepSeek 或 dsh-web-service 作者对 SHE 的官方认可。
- `@qwen-code/qwen-code` 的 npm 元数据未声明 `license` 字段；本文件按其上游仓库的 Apache-2.0 许可证记录。实际发布前应再次核对对应版本。
- `@deepseek-ai/dsh`、`@opencode/cli`、Hermes、Pi、Kimi Code、Qwen Code、ZCode 等是各自作者/组织的独立项目。SHE 只是提供可选 runtime recipe 和适配器。
- 原始模型 Provider key 不应进入 sandbox 镜像、构建参数、环境变量或第三方日志；SHE 通过宿主 credential store / model-proxy 注入模型请求。
- 如发现作者、仓库或许可证信息有误，应优先以对应版本的 `LICENSE`、`package.json` 和上游仓库为准，并修正本生成脚本中的外部组件元数据。
