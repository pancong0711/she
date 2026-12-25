# ADR-0006: Model Credential Boundary and Sandbox Key Isolation

> 状态：Accepted；Phase 0–2 已实现（文件凭据后端 + HostModelProxy/sidecar），Phase 3 与真机验收待完成
> 日期：2026-11-30
> 关联：`SECURITY.md`、`docs/SANDBOX-AGENT-CONFIG.md`、`docs/ARCHITECTURE.md`

## 1. 背景

当前 OpenCode sandbox 的 provider API key / OAuth auth 保存在 sandbox 自己的持久 home 中：

```text
/home/agent/.config/opencode/opencode.jsonc
/home/agent/.local/share/opencode/auth.json
/home/agent/.local/share/opencode/
```

这满足“一个 sandbox 一个 agent、凭据不跨 sandbox 共享”，但仍然是**容器内明文凭据**。
Agent 通常会获得 shell、文件读取、网络和 MCP/tool 能力；提示词注入或恶意仓库内容可能诱导 agent
读取凭据并外传。仅靠 system prompt、OpenCode permission rules 或“不要读 secret”不是安全边界。

为了降低这个风险，SHE 应把**长期 provider 凭据移出 sandbox**。

## 2. 关键结论：不要把原始 API key 每次传给 sandbox

“宿主保存 key，每次调用时通过环境变量、命令行、临时文件或 stdin 传给 sandbox 内 agent”
比长期文件稍有改善，但**不是可靠的隔离边界**：

- 环境变量可被同进程 shell/tool 通过 `env`、`/proc/self/environ` 读取；
- argv 可能出现在 `ps`、日志、崩溃报告和 shell history 中；
- 临时文件仍可被 agent 的读文件工具读取；
- stdin 只保护传输阶段，agent 进程最终仍需持有明文；
- 一旦 prompt injection 获得工具执行能力，它可以读取 agent 能读取的一切；
- 短生命周期只缩小窗口，不改变“agent 有权持有 key”这一事实。

因此，**不继续采用“每轮把 raw API key 注入 sandbox”的设计**。

## 3. 目标架构：Host-side Model Credential Broker

长期凭据只存在于宿主侧，sandbox 内视为不可信执行环境。推荐链路：

```text
sandbox agent
  → 127.0.0.1 / internal proxy endpoint（只拿到 opaque capability token）
  → SHE model credential broker / egress proxy（宿主侧，持有真实 provider key）
  → provider API
```

broker/proxy 负责：

1. 验证 per-sandbox capability token；
2. 校验目标 host/path 是否在该 sandbox 的 model allowlist 内；
3. 在转发前注入 provider `Authorization` 或 OAuth header；
4. 从请求/响应日志中移除所有凭据 header；
5. 限制模型白名单、请求速率、并发、token budget 和审计事件；
6. token 可轮换、撤销，且只在某个 sandbox 生命周期内有效。

sandbox 内 agent 配置只看到：

```text
base URL: http://<broker-endpoint>/providers/<provider-id>
credential: opaque sandbox capability token
```

即使 agent 被提示词注入，它最多能滥用该 sandbox 的**受限模型调用能力**，不能获得长期 provider key，
不能调用其他 provider，也不能把凭据带到其他 sandbox。

### 3.1 网络边界

只做 HTTP header 注入还不够，必须同时限制 sandbox 直接 egress：

- 为 sandbox 建立独立的 internal Docker network；
- credential proxy 双宿在该 network 与受控 egress network 上；
- sandbox 默认不能直连公网/DNS，只能访问 proxy；
- proxy 只允许声明的 provider host 和必要路径；
- proxy 停止时 fail closed，而不是自动回退到“直连 + 明文 key”。

### 3.2 存储边界

长期凭据的优先级：

1. OS keychain / secret service
   - macOS Keychain；
   - Windows Credential Manager；
   - Linux Secret Service（可用时）。
2. SHE 用户目录中的 0600 credential file
   - 例如 `$SHE_HOME/config/credentials/<credential-id>.json`；
   - 目录 0700，文件 0600；
   - atomic write；
   - 不进入 SQLite，不进入 prompt、artifact、event payload 或 PWA localStorage。
3. 环境变量仅作为开发/CI 临时输入
   - 不作为长期安全存储；
   - diagnostics 明确标记为 `env-ephemeral`；
   - 不推荐生产长期使用。

PWA 永远不展示 secret 回显。即使未来支持在 PWA 输入新 key，也必须：

- 通过同源/显式 local action 的本地认证 endpoint；
- 不写入浏览器 storage；
- 不记录 request body；
- 不把 key 放入 URL、query 或日志；
- 操作产生审计事件（只记录 credential ref、provider、动作，不记录值）。

## 4. 分阶段实施

### Phase 0：边界与文档（本轮）

- 明确禁止 raw key 注入 sandbox；
- 诊断/日志/prompt/artifact 不包含 secret；
- PWA 只展示 provider/model/variant/effort 等非 secret 选择。

### Phase 1：Host credential store（文件后端与管理 API 已实现）

- `she credential set <id> --provider <provider>`（TTY/stdin，不进入 argv）；
- `she credential list` 只显示 id/provider/backend/available；
- `she credential remove <id>`；
- `credentialRef` 仅保存引用，不保存值；
- `@she/credential-store` 文件后端已实现（0700 dir / 0600 atomic file / list 不含 secret）；
- `she credential set/list/remove` 已实现；
- `GET /v1/admin/model-credentials` 只读诊断 API 与 PWA 宿主凭据管理入口已实现（只返回 metadata，不回显 secret）；
- 待实现：OS keychain backend、独立凭据操作审计事件与真机验收。

### Phase 2：Model proxy + sidecar（已实现）

- `@she/model-proxy` 已实现 host-side proxy、opaque capability、path/model allowlist、request/byte/token/cost 预算、credential 注入、metadata-only audit 与连接级 DNS/SSRF 校验；
- broker/control-plane 已把 proxy 接入每 sandbox 独立的 internal Docker network，并通过只读挂载的 UDS + sidecar 注入 Authorization；
- capability token 只存在于 sidecar 目录（0600），sandbox 本身不持有；destroy 时自动 revoke，轮换无需重启 sidecar；
- OpenCode/Qwen/dsh/Kimi/MCode/Claude Code/Codex 已具备受管 model-proxy 配置写入，保留用户其他 provider 配置；
- proxy/sidecar 不可用或内部网络断开时 fail closed，不回退公网直连；
- real-Docker E2E 已覆盖 internal network DNS、UDS、rotation、health、usage 与 transform；
- 当前仍以文件凭据后端为主；OS keychain 与 Windows/macOS Docker Desktop 真机验收待完成。

### Phase 3：通用化

- 多 provider adapter；
- keychain backend；
- per-sandbox 模型/预算/速率策略；
- 审计和用量导出；
- 凭据轮换与 sandbox 重建提示；
- Windows/macOS/Linux 真机验收。

## 5. 明确不做

- 不把 raw provider key 作为普通环境变量注入 sandbox；
- 不把宿主机 OpenCode auth 自动复制进 sandbox；
- 不在 PWA、日志、events、artifacts、diagnostics 中返回 secret value；
- 不把“prompt 里告诉模型不要泄露”当作安全控制；
- 不因为 proxy MVP 未完成就删除当前文档中的风险提示。

## 6. 当前状态与过渡兼容

- 推荐路径：model-proxy sandbox 使用 internal-only network + sidecar + host credential store；sandbox 只持有 sidecar 管理的 opaque capability，不持有 provider key；
- 过渡兼容：仍允许不含 model-proxy 的旧式 sandbox 配置，但其明文凭据风险不变，必须按最低权限/短期凭据/隔离 workspace 使用；
- 诊断与 PWA 只返回 credential metadata、模型列表和可用性，不返回值；
- 不允许因为兼容旧配置而放宽 path/model allowlist、私有地址策略或 fail-closed 行为。
