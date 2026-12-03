# 实现：PWA 飞书 Connector 配置、自动默认值与 legacy 清理

> 日期：2026-12-03 ｜ 分支：`feat/pwa-connector-setup`
> 目标：飞书 ↔ SHE 的验证不再依赖 terminal；PWA 内完成安装、配置、启动、状态检查和路由。

## 1. 页面调整

Gateway 页面现在只有一条飞书连接入口：

- 删除旧“外部 feishu4dsh connector 状态 URL”卡片；
- 删除 legacy 内置 Feishu gateway 检测/停止卡片；
- 保留 Connector Registry、Control plane gateway.v1、Secretary 路由和 secret boundary。

Connector 卡片采用响应式网格和 `minmax(0, 1fr)`，输入框 `width:100%; min-width:0`，
长路径使用 `overflow-wrap:anywhere`，避免窄屏重叠和遮盖。

## 2. 新增 Connector 默认值

PWA 点击“添加飞书 Connector”时，页面自动填入：

```text
connectorId: feishu-owner
statusEndpoint: http://127.0.0.1:9090/status
processMode: companion-managed
restartPolicy: on-failure
restartDelayMs: 2000
capabilities: text.inbound, text.outbound, card.outbound
envFile: ~/.config/feishu4dsh/YYYYMMDD-feishu-owner.env
```

后续新增时自动解决冲突：

- connectorId 冲突：`feishu-owner-2`、`feishu-owner-3`；
- status 端口冲突：`9090`、`9091`、`9092`；
- envFile 冲突：同样带日期前缀和 connectorId 后缀，必要时追加序号。

用户在高级设置中可以修改全部字段。保存时 PWA 和 control plane 都会再次检查：

- connector id 唯一；
- statusEndpoint 唯一且仅 loopback；
- envFile 唯一且绝对路径。

## 3. PWA 内配置 Feishu 凭据

基础表单只要求：

- Feishu App ID；
- Feishu App Secret。

companion 新增本地接口：

```text
GET  /api/connectors/defaults
GET  /api/connectors/:id/env
POST /api/connectors/:id/env
```

POST 要求 `X-SHE-Local-Action: 1`，并执行：

1. 校验 connector 存在且 channel=feishu；
2. 校验 envFile 位于 `$XDG_CONFIG_HOME/feishu4dsh/` 或 `~/.config/feishu4dsh/` 下；
3. 生成 connector env；
4. 原子写入 mode 0600；
5. 返回非 secret 摘要（App ID、是否配置 Secret、domain、ACL、socket/token 配置状态）。

App Secret 不进入 Connector Registry、不返回给浏览器、不进入日志或 agent prompt。
PWA 的“保存并启动”会依次保存 Registry、写入 env、启动 connector，并自动刷新
env/process/Feishu/SHE/ready 状态。

## 4. legacy 清理

已删除：

- `apps/feishu-gateway/`；
- `apps/companion/feishu-gateway-manager.mjs`；
- `apps/companion/gateway.mjs`；
- `/api/feishu/gateway/*`；
- `/api/gateway` 与 `gateway.json`；
- PWA `FeishuGatewayStatus` / `saveFeishuGatewayConfig` / `controlFeishuGateway`；
- companion bundle 中的内置 gateway 构建与复制；
- 相关旧测试。

当前主线不再兼容内置 Feishu gateway 运行时；需要旧行为只能回退旧 companion。

## 5. 验证

```text
pnpm install --frozen-lockfile                 ✓
tsc -b                                          ✓
vue-tsc --noEmit                                ✓
vite build                                      ✓
Vitest                                         79 files / 377 tests ✓
```

本地 companion API 实测：

- 已有 `feishu-owner:9090` 时，defaults 自动返回 `feishu-owner-2:9091`；
- env 写入后 mode 为 0600；
- 响应不包含 App Secret 值。

## 6. 仍需真机验收

- [ ] PWA 安装 feishu4dsh connector；
- [ ] PWA 添加 Connector 并填写真实 App ID/Secret；
- [ ] “保存并启动”后 `/status.ok=true`；
- [ ] PWA 显示 Feishu connected、SHE connected、ready；
- [ ] Secretary 路由可收到飞书消息并回复；
- [ ] 第二个飞书 App 自动分配不同 connectorId/端口/env 且不串线。
