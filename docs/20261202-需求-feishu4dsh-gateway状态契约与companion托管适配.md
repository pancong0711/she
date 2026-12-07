# 需求：feishu4dsh standalone gateway 状态契约与 companion 托管适配

> 日期：2026-12-02 ｜ 状态：待 feishu4dsh 侧检查并执行  
> 读者：feishu4dsh 维护者  
> 来源：SHE 侧 Gateway/Connections 收敛评审  
> 关联：`docs/20261202-交接-SHE连接方法需求与Gateway收敛.md`（feishu4dsh 仓库）、`docs/GATEWAY.md`  
> 说明：本文件位于 SHE 仓库，供 feishu4dsh 侧复核后迁移/落地；SHE 不直接修改 feishu4dsh 仓库。  
> 范围：只列 feishu4dsh 侧需要配合的代码与契约修复；SHE 侧页面、Companion API 和进程管理不在本单内实现。

## 1. 结论：问题跨两侧，但 feishu4dsh 侧确需修复

当前 SHE PWA 存在一个具体的误判链路：

```text
feishu4dsh-gateway /health 始终返回 HTTP 200（即使 gateway.health().ok === false）
  → SHE companion 只按 response.ok 判断 reachable
  → PWA 把 reachable 显示为 connected
```

因此不能只改 SHE 侧，也不能只改 feishu4dsh 侧：

| 侧 | 必须做的工作 |
|---|---|
| feishu4dsh | 提供结构化、可区分“进程活着 / 通道已连 / SHE 已就绪”的状态；明确 `/health` 与 `/status` 语义；补齐状态字段、错误、版本、能力与进程契约 |
| SHE | Companion 停止只用 HTTP 2xx 判断连接；改为消费 `/status` 并解析 `ok`；由 companion 托管 connector 进程；PWA 只作为可选 UI；legacy 迁移与页面收敛 |

本文只定义 feishu4dsh 侧需要完成的部分。状态契约同时应尽量与钉钉 connector 保持一致，避免 SHE 侧出现两套连接状态模型。

## 2. 已确认的部署与边界决策

以下决策用于约束 feishu4dsh 侧实现：

1. **connector 进程由 SHE companion 托管**，不由 PWA 持有，也不要求 PWA 常开。
2. **关闭浏览器/PWA 不停止 connector、companion 或 core**。PWA 只是前端；connector 是独立进程。当前 launcher 通过 `spawn` 管理 companion，关闭浏览器不会触发停止；SSH/终端退出是否会停止取决于 companion 是否运行在 systemd user service/tmux 下。服务器部署应使用 `systemd --user` + linger 或等价常驻方式，并用 `SHE_NO_BROWSER=1` 禁止自动开浏览器。
3. **连接器必须支持 headless 运行**：SSH 终端、systemd user service 或 companion 子进程均可，不依赖桌面浏览器。
4. **connector 前台运行**：不自行 daemonize，不自行安装 systemd 服务，不自行启动浏览器；由 companion 负责 spawn、重启、停止、日志归属和升级编排。
5. **飞书 App Secret 只由 connector 读取**。companion 可以持有 env 文件路径，但不读取、不返回 secret 值。
6. **一个飞书 App / 机器人只能运行一个 connector**。connector 至少应暴露可安全展示的账号标识，供 SHE 做冲突提示。
7. **connector 不做 agent 路由**。普通消息、`/` 命令、@ 提及都原样/结构化传给 SHE；会话、topic、agent 选择由 SHE 负责。
8. 本次不要求改造钉钉 connector；但新增的通用状态字段应能被钉钉复用，避免两套状态语义漂移。

## 3. 目标状态契约

### 3.1 HTTP 端点语义

建议将以下语义固定下来：

| 端点 | 用途 | 响应 |
|---|---|---|
| `GET /health` | liveness（HTTP 服务是否工作） | HTTP 200；只表示进程/HTTP 服务存活，不代表已就绪 |
| `GET /ready` | readiness（是否可接收飞书消息并转发 SHE） | 就绪时 HTTP 200；未就绪时 HTTP 503，body 仍含结构化原因 |
| `GET /status` | companion/PWA/人工诊断 | HTTP 200；body 必须包含完整状态，`ok` 表示是否 ready |

关键要求：

- SHE companion 应优先探测 `/status` 并解析 body 的 `ok` 与分项状态，不能再把 `/health` 的 HTTP 200 当作 connected。
- `/status` 在未就绪时仍返回 HTTP 200，因为“状态查询成功”不等于“业务 ready”；`ok: false` 必须准确表达未就绪。
- `/ready` 可选实现，但推荐实现，便于 systemd/容器/外部监控使用。
- 所有端点只监听 loopback（`127.0.0.1`），返回 `cache-control: no-store`。

### 3.2 `/status` 推荐结构

保留现有顶层字段一段时间以兼容旧调用方，同时增加嵌套状态：

```json
{
  "schema": 1,
  "ok": false,
  "backend": "she",
  "connector": "feishu4dsh",
  "version": "0.23.x",
  "checkedAt": 1790000000000,
  "process": {
    "state": "running",
    "pid": 1234,
    "startedAt": 1789999990000,
    "lastExitCode": null
  },
  "feishu": {
    "connected": false,
    "reconnecting": true,
    "accountLabel": "cli_xxx",
    "botName": "SHE 助手",
    "lastInboundAt": null,
    "lastOutboundAt": null,
    "lastError": {
      "code": "feishu_connect_failed",
      "message": "…",
      "retryable": true,
      "remediation": "检查 App ID/Secret、机器人能力与长连接网络"
    }
  },
  "she": {
    "reachable": true,
    "state": "unavailable",
    "protocolVersion": "gateway.v1",
    "serverVersion": "0.3.x",
    "capabilities": [],
    "lastError": {
      "code": "capability_missing",
      "message": "…",
      "retryable": false,
      "remediation": "升级 feishu4dsh 或 SHE 到兼容版本"
    }
  },
  "capabilities": ["text.inbound", "text.outbound", "card.outbound", "file.outbound", "approval"],
  "feishuConnected": false,
  "sheState": "unavailable",
  "sheVersion": "0.3.x"
}
```

字段要求：

- `schema` 必须是稳定的版本号，首次为 `1`。
- `ok` 的计算必须是：进程 started && Feishu transport connected && SHE runtime ready && 协议/必需能力兼容。
- `connector` 固定为 `feishu4dsh`；`version` 来自 package version。
- 必须能区分以下几类问题：
  - 进程没启动（由 companion 判断，HTTP 不可达）；
  - 进程在但配置无效/启动失败（HTTP 可能不可达，`--check-config` 可提前发现）；
  - 飞书 transport 未连接/重连中；
  - SHE socket/token/health/hello 失败；
  - SHE 协议版本或 required capabilities 不兼容；
  - 已连接但事件泵失败或 task/topic 关联异常。
- `lastError` 必须是脱敏后的可操作错误，包含稳定的 `code`、`message`、`retryable`、可选的 `remediation`；不能包含 token、App Secret、SHE bearer token、socket 私密路径以外的敏感值。
- `accountLabel` 只用于区分账号，建议使用 App ID 脱敏或 bot 名称，不返回 secret。
- 状态查询本身不能发起会阻塞或改变业务状态的网络操作；`checkedAt` 为响应生成时间。

### 3.3 错误码建议

至少覆盖：

```text
config_invalid
config_secret_missing
config_file_insecure
feishu_connect_failed
feishu_reconnecting
she_socket_unavailable
she_auth_failed
she_health_failed
she_protocol_incompatible
she_capability_missing
runtime_starting
runtime_stopped
internal
```

错误文案必须能让 SHE 直接展示给用户，不能只返回 `unreachable` 或裸 `Error`。

## 4. feishu4dsh 侧代码修复工作项

### F1. 抽出可测试的状态模型

涉及：

- `src/gateway/she-gateway.ts`
- `src/gateway/main.ts`
- `src/integrations/she/runtime.ts`
- `src/integrations/she/events.ts`

要求：

- 增加 `SheGatewayStatus`（或等价命名）类型；
- 保留 `health()` 兼容，但让状态来源统一；
- runtime 记录 `state`、`lastError`、`lastTransitionAt`、`probe`、`capabilities`；
- transport 记录连接/重连/最近入站/最近出站/错误；
- 不在 status 中返回任何 secret。

验收：

- [ ] 单元测试能构造“已启动但 Feishu 未连接”“Feishu 已连接但 SHE 不可达”“协议不兼容”“ready”四种状态；
- [ ] `health()` / `status` 结果包含 `schema`、`connector`、`version`、`ok` 和分项状态；
- [ ] status JSON 序列化后不包含 App Secret、bearer token、encrypt key、verification token。

### F2. 修复 HTTP 端点语义

涉及：`src/gateway/main.ts`。

要求：

- `/health` 只作为 liveness，HTTP 服务存活即 200；
- 新增 `/status`，body 使用 F1 的结构化状态；
- 新增 `/ready`，`ok === true` 时 200，否则 503；
- 未实现的路径返回 404 JSON；
- 仅绑定 `127.0.0.1`；
- 如果未配置 `FEISHU4DSH_HEALTH_PORT`，状态端点不启动，但这是“未启用状态端点”，不是 connector 不健康；
- 所有端点不得通过 query/body 接收 secret。

验收：

- [ ] 在 gateway started/not-ready/ready 三种情况下断言 HTTP 状态码与 body；
- [ ] `/status` 在未 ready 时仍为 200 且 `ok:false`；
- [ ] `/ready` 在未 ready 时为 503；
- [ ] 只有 loopback 可访问的测试或文档证据。

### F3. 完善进程与错误状态

要求：

- 启动失败时输出结构化 fatal 日志（stderr），并以非 0 退出码退出；
- SIGINT/SIGTERM 时优雅停止，停止超时可被 companion 强制终止；
- 状态中提供 `pid`、`startedAt`，供 companion 诊断；
- 区分“主动停止”和“异常退出”的错误语义；
- 不做自重启；重启策略由 companion 负责，避免双重 supervisor。

验收：

- [ ] 进程收到 SIGTERM 后关闭 transport、runtime 和状态 HTTP server，并在合理时间内退出；
- [ ] 启动配置错误有稳定退出码和脱敏 fatal 日志；
- [ ] companion 可从子进程退出码/日志判断失败原因，不需要解析自由文本中的 secret。

### F4. 增加无浏览器 CLI 诊断契约

目标：SSH/服务器部署不依赖 PWA。建议增加：

```text
feishu4dsh-gateway --version
feishu4dsh-gateway --check-config
feishu4dsh-gateway --status-json
feishu4dsh-gateway --doctor-json
```

最低要求：

- `--version`：输出版本号；
- `--check-config`：只解析和校验配置，不发飞书消息、不改状态；输出脱敏 JSON；配置无效时非 0 退出；
- `--status-json`：在 connector 已运行时查询本地 `/status` 并输出 JSON；不可达时返回明确错误；
- `--doctor-json` 可选：检查 env 文件权限、SHE socket/token、状态端点等，不返回 secret。

验收：

- [ ] `--check-config` 对缺失 App ID/Secret、非法端口、非法 domain、env 文件权限错误给出稳定错误码；
- [ ] 所有 JSON 输出经过脱敏测试；
- [ ] 无 PWA、无浏览器、无桌面环境下可执行。

### F5. 支持 companion 托管时的 env 文件加载边界

当前 standalone 配置主要依赖进程环境变量，文档中的 env 文件通常由 shell `source` 后启动。companion 托管时建议支持显式路径：

```text
FEISHU4DSH_ENV_FILE=/path/to/feishu4dsh.env
feishu4dsh-gateway --env-file /path/to/feishu4dsh.env
```

要求：

- 只由 connector 读取 env 文件内容，companion 只传路径；
- 文件权限必须为 `0600`（至少不能 group/world 可读）；
- 不打印、不返回、不写入日志；
- 显式传入的 env 文件优先于默认路径；
- 保持无参时读取 `process.env` 的兼容行为。

验收：

- [ ] companion 只传路径时也能启动；
- [ ] 权限不安全时拒绝启动并返回 `config_file_insecure`；
- [ ] 日志与 status JSON 无 secret。

### F6. 日志与状态中的 secret 脱敏

要求：

- 状态、`--check-config`、`--doctor-json`、fatal error、启动日志统一走脱敏；
- 不输出 App Secret、verification token、encrypt key、SHE bearer token；
- 不输出完整环境变量集合；
- 不输出请求头、Authorization、cookie；
- 如需展示 App ID，使用脱敏形式或仅展示 bot 名。

验收：

- [ ] 增加“故意注入 secret 字符串后所有可观测输出都不包含该字符串”的测试；
- [ ] 状态端点返回的 JSON 不包含字段名 `appSecret`、`token`、`authorization` 等敏感值（字段名可保留为 `configured` 布尔值）。

### F7. 文档同步

需要同步：

- `docs/CONFIG.md`：补充 `/status`、`/ready`、CLI 参数、env 文件加载、companion 托管运行方式；
- `docs/ARCHITECTURE.md`：说明 connector 是 companion 管理的 headless 子进程，不依赖 PWA；
- `docs/TROUBLESHOOTING.md`：补充状态矩阵和排障命令；
- 如钉钉 connector 已先落地状态契约，抽出公共 schema 文档，避免飞书/钉钉字段漂移。

验收：

- [ ] 文档中的启动示例不要求浏览器；
- [ ] 文档明确 `/health`、`/ready`、`/status` 的语义差异；
- [ ] 文档明确 PWA 关闭不影响 connector/companion/core。

## 5. 明确不做

- 不实现 SHE PWA 的 Connections 页面；
- 不实现 companion 的 connector 进程管理、重启策略和安装升级编排；
- 不实现 agent 路由、@agentID 解析、topic/session 业务；
- 不把飞书消息或 secret 写入 SHE 数据库；
- 不在本工作项中改造钉钉 connector；只要求状态契约可复用，具体改动由钉钉工作项负责人确认；
- 不要求 connector 自己安装 systemd 服务；服务器常驻由 companion/launcher 的 systemd user service + linger 负责。

## 6. 建议实施顺序

1. 先定义公共 status schema（与钉钉现状对齐）；
2. 实现 F1/F2，修掉 health/status 语义与误判；
3. 实现 F3/F5，保证 companion 可托管且 secret 边界正确；
4. 实现 F4/F6，补齐 headless 诊断与脱敏；
5. 同步 F7 文档；
6. 与 SHE 联合验证 `/status` 消费、状态机映射和 PWA 关闭后连接持续运行；
7. 最后再讨论 agent 路由、@agentID、main/worker 等 SHE 业务设计，不在 connector 内实现。

## 7. 联合验收清单（feishu4dsh 侧）

- [ ] `feishu4dsh-gateway` 可在无 PWA、无桌面浏览器环境启动；
- [ ] SHE companion 关闭 PWA 后，connector 进程和飞书连接保持；
- [ ] `/status` 能区分未安装/未配置/未运行/飞书未连/SHE 不可达/协议不兼容/ready；
- [ ] `/status` 与 `/health` 不再产生“HTTP 200 = 已连接”的误判；
- [ ] `--version`、`--check-config`、`--status-json` 可用于 SSH 运维；
- [ ] connector 由 companion 前台 spawn，不自行 daemonize；
- [ ] SIGTERM 优雅退出，退出码和 fatal 日志可供 companion 判断；
- [ ] 所有日志和状态输出无 secret；
- [ ] env 文件可显式传给 connector，权限错误可诊断；
- [ ] 同一飞书 App 只运行一个 connector 的冲突检测有明确的账号标识依据；
- [ ] 与 SHE 的状态契约联合测试通过，SHE 不再依赖“只看 HTTP 2xx”的探活方式。
