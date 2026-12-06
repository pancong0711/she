# SHE companion 0.8.9（SHE App Shell）发布说明

> Release：`v0.8.9-companion.1`
> Core：`0.4.7`（本次无 Core 变更）
> 日期：2026-12-04
> 通道：stable

## 内置 feishu4dsh 0.26.3

本版将 SHE 已验证 connector 升级到 **feishu4dsh 0.26.3**，合并 DingTalk 侧最新可靠性、
文件发送与回复网络加固：

- **入站可靠性**：消息先写入 0600 原子 spool，再 ACK；SHE/DSH 成功接收后删除，启动时恢复
  未完成 spool，崩溃不再静默丢消息；
- **同会话 FIFO**：同一 conversation 严格串行，不同 conversation 可并发；
- **sessionWebhook TTL registry**：稳定 `replyTargetId`，默认 90 分钟保守 TTL，过期返回
  `dingtalk_session_webhook_expired`；
- **发送可靠性**：有限重试、429/5xx/网络错误分类、空/畸形响应失败、长文本按代码围栏分片；
- **文件发送**：企业机器人 OpenAPI 媒体上传与群聊/单聊 `sampleFile` 发送；SHE 常见
  Markdown 报告本地转 DOCX；仅在实际支持时声明 `file.outbound`，失败文字降级；
- **状态修正**：启动失败显示 `process.state=failed`，`adapterId` 固定 `dingtalk4dsh`，
  成功发送清空旧错误，DSH raw 移除 webhook 并限制流式缓冲；
- **回复网络加固**：文本 webhook POST 使用 Node HTTPS，失败自动回退系统 curl；curl 配置
  通过 stdin 传入；网络错误展开 `code/errno/syscall/hostname/address/port` 与嵌套 cause；
  回复失败标记为传输错误而不是 `SHE error`。

## 与 SHE 侧契约复核

已核对 0.26.3 的接口依赖与当前 SHE 0.4.7 兼容：

- Connector 在自身 runtime 中保存入站 `RenderTarget` 并复用给命令结果和 task event，
  不会由 SHE 重建 ConversationRef；`conversation.extensions.dingtalk` 与
  `replyTo.messageId` 可保留；
- `dingtalk:message:<msgId>` 是 SHE `TaskService`/TaskSubmissionService 已支持的幂等键，
  spool 重放不会重复创建 task；
- SHE 已有 `file` RenderIntent 透传路径，connector 会根据自身 `file.outbound` capability
  选择原生文件发送或文字降级；
- 本次不改变 gateway.v1 协议版本，Core 无需升级。

## Connector 固定版本

```text
feishu4dsh: 0.26.3
tag:        connector-v0.26.3
sha256:     6f007bd0b09d432d0466aff080ba358080ce523d4fbc66849edc05018008c1b8
```

`@she/client` 固定 `0.1.3`，`@she/protocol` 固定 `0.1.2`。

## 已知边界

- DingTalk 文件发送依赖企业机器人 `robotCode`、企业内机器人发送消息权限和媒体上传权限；
  尚未完成真实租户验收；
- sessionWebhook 过期后的长任务严格必达仍需要钉钉 OpenAPI 主动发送能力；
- 钉钉卡片、审批、表单、图片和 reaction 仍不支持；
- 文件 API 与文本发送路径均不会把 sessionWebhook 原文写入 SHE 数据、状态或日志。

## 发布产物

```text
file:   she-companion-0.8.9.tar.gz
bytes:  915938
sha256: f962030d8034ea217d133bd0e7d1f9a37e99fc2ccb99853098616cf5bd82b4f7

file:   she-launcher.mjs
bytes:  34777
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
```
