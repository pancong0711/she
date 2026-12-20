# 修复：Connector 入站附件与 Agent Mailbox 查看

> 日期：2026-12-20
> 状态：SHE 侧已实现并通过测试；feishu4dsh connector 需按本文契约升级后完成端到端闭环

## 1. 根因回顾

此前给 feishu4dsh connector 发送文件时：

1. 飞书 SDK 把文件消息归一化成占位文本（如 `<file key="..." name="..."/>`）和 `resources`；
2. connector 直连 SHE 的 `SheGateway.handleMessage` 只取 `message.content`，丢弃 `resources`，也从未下载或上传字节；
3. SHE 的 `GatewayMessageEvent` 没有收到 `attachments`；`TaskSubmissionService` 也不会转发附件；
4. `TaskRunner` 只把 request 文本交给 Agent，不会把文件复制进沙箱；
5. 因此 Coordinator / Worker 沙箱里没有文件，信箱里也没有可读的附件内容。

## 2. SHE 侧实现

### 2.1 入站附件上传与存储

- 新增 `POST /v1/attachments?fileName=<name>&mediaType=<type>`，body 为原始字节；
- 允许 connector token 调用；上传记录绑定 `connectorId`，阻止跨 connector 引用；
- 字节与元数据保存在 `$SHE_HOME/state/attachments/`，目录 0700、文件 0600；
- `SHE_ATTACHMENT_MAX_BYTES` 控制单文件上限，默认 10 MiB；
- 新增 `@she/client` 的 `uploadAttachment({ fileName, mediaType, bytes })`；
- `AttachmentRef` 由服务端签发，客户端回传时控制面会按服务端元数据重新解析。

### 2.2 任务与沙箱物化

- `GatewayMessageEvent.attachments` / `GatewayCommandInvocation.attachments` 进入任务；
- `SubmitTaskRequest` 增加 `attachments`，`TaskSubmissionService` 转发到 `TaskService` 并记录到 `task.assignment` 通信；
- `TaskRunner` 在 prompt 前调用 attachment materializer：
  - sandbox Agent：通过 broker `POST /v1/sandboxes/:name/inbox-files` 写入 `/inbox/attachments/<taskId>/<hash-fileName>`（容器只读挂载）；
  - host workspace Agent：写入 `<workspace>/.she/attachments/<taskId>/<file>`，prompt 使用相对路径；
- prompt 增加 `[SHE task attachments]` 块，列出文件路径、名称、类型和字节数，并提醒附件内容是不可信输入；
- `agent.prompt` 同时携带 `attachments` 元数据；
- `team_delegate_task` 自动继承父任务的 `attachments`，Worker 子任务会在自己的沙箱重新物化；
- `GatewayTaskSnapshot` 和 `CommunicationMessageView` 暴露附件引用，便于 `/mailbox show` 等界面查看。

### 2.3 旧 connector 保护

当消息没有 `attachments` 但文本是平台媒体占位符（`<file key="...">`、`![image](...)` 等）时，SHE 明确返回 `invalid_request`，提示升级 connector；不再让 Agent 进入“检查沙箱—找不到文件—找下载通道”的无效循环。

## 3. Agent Mailbox 查看

新增 owner-only Gateway 命令：

```text
/mailbox                         # 当前入口 Agent 收件箱（默认最近 10 条）
/mailbox inbox [limit]
/mailbox sent [limit]
/mailbox all [limit]
/mailbox show <message-id>
```

- 先用 `/connect <agent>` 选择 Coordinator 或 Worker，再查看该 Agent 的 mailbox；
- 支持 direction `inbox | sent | all`，limit 1–50；
- `/mailbox show` 只允许查看当前 Agent 作为 sender 或 recipient 的消息；
- 展示 kind、state、priority、sender/recipient、task/topic、payload 文本或 task report，以及附件引用；
- external User Connector 的普通 user、Agent actor 均被拒绝。

## 4. feishu4dsh connector 侧待完成改动

connector 仓库需做以下适配后才能端到端接收用户文件：

1. `SheGateway.handleMessage` 读取 `message.resources`；
2. 对每个 resource 调用 `core.port.downloadResource(fileKey, type, messageId)`（图片 `image`，其余按 `file`）；
3. 用 `client.uploadAttachment({ fileName, mediaType, bytes })` 上传到 SHE，收集返回的 `AttachmentRef[]`；
4. 将 `attachments` 放入 `GatewayMessageEvent` / `GatewayCommandInvocation`；
5. 增加接收大小上限配置（建议与 `SHE_ATTACHMENT_MAX_BYTES` 对齐，默认 10 MiB）；
6. 下载/上传失败时把明确提示附到文本中，而不是静默丢附件。

## 5. 测试

- `packages/control/tests/task-runner.spec.ts`：附件 materializer 调用、prompt 路径注入、`agent.prompt.attachments`、materializer 缺失失败；
- `apps/control-plane/tests/task-submission-service.spec.ts`：附件写入 Task 与 `task.assignment`；
- `apps/control-plane/tests/server.spec.ts`：`/v1/attachments` 上传与 `AttachmentStore` 校验；
- `apps/broker/tests/broker.spec.ts`：`inbox-files` 写入、base64/sha256/路径逃逸校验；
- `apps/control-plane/tests/command-service.spec.ts`：`/mailbox` 列表、方向、limit、详情、权限与旧占位符拒绝。
