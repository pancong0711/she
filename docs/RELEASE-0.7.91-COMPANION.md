# SHE companion 0.7.91（SHE App Shell）发布说明

> Release：`v0.7.91-companion.1`
> Core：`0.3.66`
> 日期：2026-12-03
> 通道：stable

## Connector 主线

本次正式版把飞书与钉钉 Connector 收敛到同一条链路：

```text
平台 Bot → Connector 进程 → SHE control plane → 专用 Secretary Agent
```

- 每个 Connector 创建时必须绑定一个已注册、enabled 的 Secretary Agent；
- 一个 Agent 不能绑定多个 Connector；
- Agent 绑定创建后固定，普通编辑不允许切换；
- 消息按 `connectorId → connector.agentId` fail-closed 路由，不 fallback 到 legacy route、默认 Agent 或宿主 OpenCode；
- legacy SecretaryRoute 保留为旧配置兼容。

## 钉钉 Connector 首期接入

PWA Gateway 页面现在可以：

- 分别添加飞书 Connector 或钉钉 Connector；
- 钉钉自动分配 `dingtalk-owner`、9190 起的 loopback 状态端口和带日期前缀的 env 文件；
- 配置 DingTalk Client ID、Client Secret、可选 Robot Code；
- 配置 `DINGTALK_ALLOWED_SENDER_IDS` / `DINGTALK_ALLOWED_CONVERSATION_IDS` ACL；
- 查看 DingTalk transport、SHE、ready、agent bound 和脱敏进程日志。

companion 侧：

- 安装固定 feishu4dsh release 后同时验证 `feishu4dsh-gateway` 和 `dingtalk4dsh-gateway`；
- `channel=feishu` 使用 `feishu4dsh-gateway --env-file <path>`；
- `channel=dingtalk` 使用 `dingtalk4dsh-gateway --env-file <path>`；
- 平台 secret 只写入本地 mode `0600` env 文件，不进入 Connector Registry、PWA 持久存储、agent prompt 或审计日志；
- 读写 env 仅返回是否已配置等摘要信息，不回显 secret。

钉钉首期仅支持 Stream Mode 文本/Markdown 双向。卡片、文件、图片、审批/表单和主动推送尚未实现，真实钉钉租户端到端验收仍需在部署环境完成。

## gateway.v1 任务进度折叠契约

- 新增 `GATEWAY_TASK_PROGRESS_STAGES_V1`：`queued / dispatching / submitted / running`；
- `task.failed` 增加显式 `outcome` 与 `terminal`，区分 failed/cancelled/interrupted/needs_attention；
- `artifact.created` 携带真实 `topicId`，并增加可选 `kind / caption / final`；
- golden fixtures 覆盖 gateway.v1 的 task event 全事件族；
- `@she/protocol` 升到 `0.1.2`。

## 升级说明

从 stable 0.7.75 / core 0.3.55 或 dev 0.7.90-dev.1 升级时：

1. 先更新 companion 和 core；
2. 在 PWA Gateway 页面安装或更新固定的 feishu4dsh connector；
3. 已有飞书 Connector 无需重建；旧 Connector 未绑定 Agent 时需一次性补绑；
4. 新增钉钉 Connector 时选择专用 Secretary Agent，再填写平台凭据并“保存并启动”。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.91-companion.1
core:    https://github.com/pancong0711/she/releases/tag/v0.3.66-core.1
```

## 发布产物

```text
file:   she-companion-0.7.91.tar.gz
bytes:  267488
sha256: 8433f23ae81b1ba72e6072e38768ba1618db8fb0988ee6a9488a46d6bdad3167
```

```text
file:   she-launcher.mjs
bytes:  34777
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 80 files / 388 tests
PWA production build                        ✓
companion bundle verify + launcher checksum ✓
core bundle smoke                           ✓
```
