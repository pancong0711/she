# feishu4dsh 协同检查清单：SHE dsh 0.3.0-rc.2 升级与 dsh-web 下线

> 日期：2026-12-15
> 适用范围：feishu4dsh 作为 SHE `gateway.v1` channel adapter 的协同部分
> 明确不包含：feishu4dsh 作为 DSH 插件的适配/升级
> 关联：
> - `docs/20261215-任务-dsh-0.3.0升级与dsh-web下线.md`
> - `docs/compatibility-feishu4dsh.md`
> - `docs/feishu4dsh-integration.md`

## 1. 结论

本轮 SHE 侧变更：

- 将 sandbox 内 `@deepseek-ai/dsh` 默认版本从 `0.2.2-rc.5` 升级到 `0.3.0-rc.2`；
- 保留 `dsh-acp` 为 dsh 主推 runtime，`dsh` headless 作为 legacy command runtime；
- 下线 `dsh-web` / `dsh-web-service` recipe、Web adapter 和 HTTP runtime 分支；
- 不修改 SHE `gateway.v1` 协议；
- 不修改 `@she/protocol`、`@she/client` 公共包版本；
- 不修改 feishu4dsh connector 的公开调用契约。

因此：

1. **feishu4dsh 不需要为本次 dsh 升级或 dsh-web 下线改 gateway adapter 代码。**
2. **本轮不需要 feishu4dsh 发布新 connector 版本。**
3. SHE 侧 `apps/companion/feishu4dsh-connector-release.mjs` 可继续 pin `feishu4dsh@0.27.3`、`@she/client@0.1.4`、`@she/protocol@0.1.3`。
4. feishu4dsh 侧只需要做以下协同确认和一次联调回归。


### SHE 侧已完成的相关回归

- `apps/companion/tests/feishu4dsh.spec.ts`
- `apps/companion/tests/feishu4dsh-connector-release.spec.ts`
- `packages/client/tests/feishu4dsh-compat.spec.ts`
- `apps/control-plane/tests/feishu4dsh-approval-compat.spec.ts`
- `apps/control-plane/tests/gateway-bridge.spec.ts`
- `apps/control-plane/tests/gateway-principal-resolver.spec.ts`

上述测试与全量 Vitest（178 files / 862 tests）均通过，说明本轮 SHE 变更没有改动 feishu4dsh 依赖的 gateway.v1 契约和 connector pin 机制。

## 2. feishu4dsh 侧检查项

### F1. 确认无 dsh-web / sandbox recipe 硬编码

- [ ] 检查 feishu4dsh 的 SHE 集成代码、文档、帮助文案和示例配置，是否出现 `dsh-web`、`dsh-web-service`、`she-agent-dsh-web` 或 sandbox recipe id。
- [ ] 如有，改为不绑定具体 sandbox recipe：
  - 对外表述统一为“Agent runtime 由 SHE 管理”；
  - 推荐 runtime 场景可写 `dsh-acp`，但不要作为协议字段或强校验。
- [ ] 确认 feishu4dsh 不通过 SHE API 创建/选择 sandbox recipe；若存在，需要与 SHE 侧确认改用 `dsh-acp`。

### F2. 确认 gateway.v1 契约未变

- [ ] 确认 `compatibility.json` 仍为：
  - `gatewayProtocol: gateway.v1`
  - `@she/protocol: 0.1.3`
  - `@she/client: 0.1.4`
- [ ] 确认本轮无需升级 `@she/client` / `@she/protocol`。
- [ ] 确认 feishu4dsh 依赖的 SHE API 仍存在且语义未变：
  - `POST /v1/messages`
  - `GET /v1/events`
  - `GET /v1/snapshot`
  - `GET /v1/health`
  - `GET /v1/hello`
  - `POST /v1/approvals/:approvalId/resolve`
  - `POST /v1/approvals/:approvalId/cancel`

### F3. 使用同一套 connector 版本做联调回归

使用 `feishu4dsh@0.27.3` + SHE 本次变更后的版本，确认：

- [ ] `/v1/hello` 握手成功，capability 协商与之前一致。
- [ ] 普通消息 → SHE 创建/复用 Task → gateway 事件流 → 最终回复正常。
- [ ] `/she` 命令及 `/list`、`/status` 等直接命令正常返回。
- [ ] Task 进度折叠（TaskFold）与 `RenderTarget`、`taskId/topicId` 关联正常。
- [ ] 审批事件仍以 gateway.v1 顶层 `type=approval` 到达，`resolve`/`cancel` 正常。
- [ ] feishu4dsh 的 actor 断言（`feishu:<open_id>` HMAC-SHA256）与 SHE 校验一致。
- [ ] 如果使用 DingTalk 分支，DingTalk connector 走同一 gateway 契约的回归不回归。

### F4. 基于 capability 的降级行为确认

- [ ] feishu4dsh 展示的 Agent/能力信息以 `/v1/hello`、`/v1/snapshot` 或服务端返回为准，不假设某个 dsh runtime 一定存在。
- [ ] dsh-web 消失后，feishu4dsh 不需要新增错误处理分支；若服务端少返回一个 Agent，应自然按“无此 Agent/不可用”处理。
- [ ] 如果 feishu4dsh 内置了 runtime 名称映射或帮助文案，确认不会展示“dsh-web”为可选 runtime。

### F5. 发布与 pin 协同（仅当 feishu4dsh 有新 release）

- [ ] 若 feishu4dsh 因其他需求发布新版本，需提供：
  - 不可变 connector tarball；
  - `SHA256SUMS`；
  - 对应 `@she/client` / `@she/protocol` 版本声明。
- [ ] SHE 侧随后更新：
  - `apps/companion/feishu4dsh-connector-release.mjs`
  - `apps/companion/tests/feishu4dsh-connector-release.spec.ts`
  - Companion 内嵌 connector 资产与 release manifest。
- [ ] 本轮 dsh 升级本身不触发上述发布动作，除非 feishu4dsh 主动发版。

## 3. 边界确认

| 事项 | SHE 侧 | feishu4dsh 侧 |
|---|---|---|
| sandbox 内 dsh 版本 | 负责 | 不感知 |
| `dsh-acp` / `dsh` headless runtime 选择 | 负责 | 不感知 |
| dsh-web 下线 | 负责清理 recipe/adapter/docs | 仅清理文案中的引用 |
| `gateway.v1` 协议 | 保持不变 | 保持现有实现 |
| `@she/client` / `@she/protocol` | 本轮不变 | 不升级依赖 |
| RenderIntent / 卡片 / 文件 / 审批 UI | 输出语义化事件 | 平台渲染 |
| 飞书 App 凭据 | 不读取 | 自己保管 |

## 4. 联调记录模板

| 检查项 | 结果 | 备注 |
|---|---|---|
| F1 无 dsh-web 硬编码 | 待检查 | |
| F2 gateway.v1 / client / protocol 未变 | 待检查 | |
| F3 hello + 消息 + 事件 + 审批回归 | 待检查 | |
| F4 capability 降级 | 待检查 | |
| F5 发布/pin 协同 | 不适用/待定 | 本轮无需发版 |

## 5. 结论确认

- feishu4dsh 侧完成上述检查并回复结果后，SHE 可确认本次 dsh 升级与 dsh-web 下线不会影响飞书通道。
- 如发现 feishu4dsh 对 `dsh-web` 或特定 runtime 有硬编码，则按 F1 单独修正；该修正不改变 `gateway.v1`。
