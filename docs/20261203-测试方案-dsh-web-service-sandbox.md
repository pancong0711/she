# 测试方案：在 sandbox 内运行 dsh-web-service，并在 sandbox 外验证

> **已废弃/历史文档（2026-12-15）**：`dsh-web` / `dsh-web-service` recipe 已从 SHE 下线，相关 adapter、HTTP runtime 分支和文档入口已移除。后续 dsh runtime 统一以 `dsh-acp` sidecar 为主，`dsh` headless 仅保留为 legacy command runtime。本文仅保留历史记录。


> 日期：2026-12-03
> 工作树：`.worktrees/dsh-long-session`
> 状态：测试方案 + 初步 sandbox smoke 已完成；dsh + dsh-web-service 创建时同装与 HTTP driver 已开始落地
> 关联：[dsh web / OpenCode HTTP 兼容性调研](20261202-调研-dsh-web服务与OpenCode-HTTP兼容性.md)

## 1. 结论

可以，而且适合在 SHE 的 sandbox 里做。

测试目标不是“把 OpenCode Go API key 原样塞进 sandbox”，而是验证以下完整链路：

```text
Sandbox 外
  SHE / 测试脚本
    → curl / UDS tunnel
    → sandbox 内 dsh-web-service HTTP/SSE
    → sandbox 内 dsh session/agent
    → SHE model-proxy sidecar
    → 外部模型 API
```

API key 应保存在宿主侧 credential store，由 model-proxy 注入到上游请求；sandbox 只拿 capability token 或受控 endpoint，**不把原始 key 通过 env/argv/文件注入 sandbox**。这符合 ADR-0006 和现有 dsh model-proxy E2E 的设计。

本次已完成的 smoke：

- 在 `she-agent-dsh:e2e-latest` 容器内安装 `dsh-web-service@0.8.1`；
- 启动 `dsh web`；
- 验证主端口和独立端口的 `/api/v1/system/status` 返回 200；
- 验证 `POST /sessions` 返回 201；
- 验证 `POST /sessions/:id/prompt-stream` 能建立 SSE 并产生 `connected`、`turn_end`、`done` 事件；
- 因为 smoke 没有接入模型凭据，prompt 按预期返回 `MISSING_CREDENTIAL`，而不是路由/插件故障。

这说明：**sandbox 内运行 dsh-web-service 本身可行，下一步是接 model-proxy 做带真实模型的完整测试。**

## 2. 测试环境

### 2.1 镜像与版本

| 项 | 建议值 |
|---|---|
| Agent 镜像 | `she-agent-dsh:e2e-latest`（由 `scripts/e2e-agent-images.mjs` 构建） |
| dsh | `0.2.2-rc.5` |
| Node | 镜像内置 Node 24 |
| dsh-web-service | 固定版本 `0.8.1`，使用本地 tarball，避免测试期间 npm 漂移 |
| sidecar | `she-model-proxy-sidecar:0.3.0` |
| 测试隔离 | 每个用例独立 sandbox / 独立数据目录 |

### 2.2 端口与访问方式

dsh-web-service 有两种入口：

1. **主 DSH WebServer 前缀路由**：`http://127.0.0.1:<dsh-web-port>/api/v1`
2. **插件独立端口**：默认从 `31800` 开始分配，适合第三方稳定调用

sandbox 测试优先暴露独立端口，因为：

- 主端口随 dsh 启动变化；
- 独立端口可以固定；
- 更适合后续通过 UDS tunnel 暴露给 SHE。

生产方向不应直接发布容器端口，而应复用现有 Agent HTTP UDS tunnel：

```text
SHE host
  → <sandbox>/agent-runtime/agent.sock
  → sidecar forwarder
  → sandbox 内 127.0.0.1:31800
```

### 2.3 凭据传递

推荐：

```text
宿主 CredentialStore
  → HostModelProxy
  → model-proxy sidecar 注入 Authorization
  → dsh 的 she-proxy provider
```

不推荐：

- `docker exec -e OPENCODEGO_API_KEY=...`
- 把 key 写进 sandbox 的 `cordis.patch.yml`
- 把 key 写进 `/tmp`
- 把 key 放进 agent prompt

测试脚本中可以写假 key（如 `sk-e2e-*`）用于验证代理注入；真实 key 只进入宿主 credential store。

## 3. 测试前置

### 3.1 构建基础产物

```bash
pnpm build
bash scripts/build-model-proxy-sidecar.sh
node scripts/e2e-agent-images.mjs
```

### 3.2 准备 dsh-web-service tarball

建议固定版本：

```bash
npm pack dsh-web-service@0.8.1
```

把 tarball 复制进测试 sandbox，或预先构建进专用测试镜像。

### 3.3 sandbox 内安装

```bash
export HOME=/home/agent
export PATH="/opt/she/agents/dsh/0.2.2-rc.5/bin:$PATH"

dsh plugin --profile web add /tmp/dsh-web-service-0.8.1.tgz
```

当前镜像没有把 npm global bin 放入 PATH，必须先补 PATH；否则会报 `pnpm ENOENT`。

## 4. 测试矩阵

### T1. 插件加载与健康检查

- 启动 `dsh web --host 127.0.0.1 --port 3099 --no-open`；
- 检查进程存活；
- `GET /api/v1/system/status`；
- `GET /api/v1/openapi.json`；
- 检查 `standaloneRunning=true`、`standalonePort` 可访问。

通过标准：

- status 200；
- name 为 `dsh-web-service`；
- OpenAPI 可下载；
- 独立端口也可返回 status。

### T2. 鉴权边界

- 默认关闭 auth 时业务路由可访问；
- 开启 API key 后：
  - 无 key → 401；
  - 错误 key → 401；
  - 正确 Bearer/X-API-Key → 200；
- Admin Token 只能管理 API keys，不能与数据面 key 混用；
- 非 loopback 的 key 管理请求默认拒绝。

### T3. Session 生命周期

- `GET /sessions` 初始为空；
- `POST /sessions` 创建；
- `GET /sessions/:id` 查询；
- `PUT /sessions/:id` 改标题/模型；
- `GET /sessions/:id/history`；
- `DELETE /sessions/:id` 后不再出现在列表；
- 重复删除/不存在 ID 的错误码正确。

### T4. 模型与 Provider

- `GET /models` 能看到 `she-proxy`/测试模型；
- `GET /providers` 能返回 provider 信息；
- `PUT /models/default` 切换默认模型；
- 新 session 使用切换后的默认模型；
- 模型不可用时返回结构化错误，而不是进程崩溃。

### T5. 同步 prompt

- `POST /sessions/:id/prompt`；
- 使用假 upstream 返回固定文本；
- 断言 HTTP 200、最终文本、model id；
- 断言 upstream 收到的 Authorization 是宿主注入的真实/假 key；
- 断言 sandbox 内查不到原始 key。

### T6. SSE prompt-stream

- `POST /sessions/:id/prompt-stream`，`Accept: text/event-stream`；
- 断言收到：
  - `connected`
  - `delta`
  - 工具事件（如触发）
  - `turn_end`
  - `done`
- 验证每 15s heartbeat；
- 验证长任务不被固定总时长截断；
- 验证 client 断开后服务端清理订阅。

### T7. Session events 订阅

- `GET /sessions/:id/events`；
- 另起 prompt；
- 断言事件流持续收到增量；
- 断开重连后新事件仍可读；
- 验证心跳和连接清理。

### T8. Cancel

- 启动一个长任务 prompt；
- `POST /sessions/:id/cancel`；
- 断言：
  - prompt-stream 以 turn_end/cancelled 收尾；
  - session 回到 idle；
  - 后续仍可发新 prompt；
  - 不残留工具进程。

### T9. 提问与回答

- 构造触发 `ask_user_question` 的场景；
- `GET /sessions/:id/questions` 读取 pending batch；
- `POST /sessions/:id/answers` 回答；
- 断言工具返回普通 tool result，turn 继续；
- 验证无人回答时按 policy 失败关闭。

### T10. 并发与隔离

- 同时创建两个 session，各自发 prompt；
- 断言事件不串 session；
- 断言模型选择、cwd、权限互不污染；
- 一个 session cancel 不影响另一个。

### T11. 长任务与超时

- 用工具/脚本制造超过 300 秒的持续事件；
- 断言 SSE 不因总时长被截断；
- 仅在 stall gap 超过阈值时报错；
- 记录首 token、最终延迟和事件数量。

### T12. 重启恢复

- 创建 session，完成一轮；
- 重启 dsh web；
- 新 session 列表和历史仍在；
- API key 配置仍在；
- 独立端口按预期 autoStart；
- 旧 SSE 连接断开后客户端能重连并收到后续/历史基线。

### T13. 失败与安全

- 模型 429/500/超时/Hang；
- sidecar 不可达；
- 端口被占用；
- 错误 key；
- 非法 Origin；
- API key 是否可能出现在日志；
- sandbox 内是否出现原始 key 或 capability token。

## 5. 外部测试方式

### 5.1 测试期快速方式

测试容器可临时发布 loopback 端口：

```bash
docker run --rm -p 127.0.0.1:33180:31800 ...
```

仅用于本地测试，不作为生产暴露方式。

### 5.2 接近生产的方式

使用 SHE 已有 Agent HTTP UDS tunnel：

```text
host 测试脚本
  → Unix socket
  → sandbox 内模型代理 sidecar
  → dsh-web-service 独立端口
```

这样不发布额外 TCP 端口，也不需要把 dsh-web-service 暴露到 LAN。

## 6. 本次 smoke 记录

### 6.1 环境

- 容器：`she-agent-dsh:e2e-latest`
- dsh：`0.2.2-rc.5`
- dsh-web-service：`0.8.1`
- 网络：首次安装插件时需要访问 npm registry；安装后测试可断网
- 未注入真实模型凭据

### 6.2 执行

```bash
export HOME=/home/agent
export PATH="/opt/she/agents/dsh/0.2.2-rc.5/bin:$PATH"

dsh plugin --profile web add /tmp/dsh-web-service-0.8.1.tgz
dsh web --host 127.0.0.1 --port 3099 --no-open
```

### 6.3 结果

- `GET http://127.0.0.1:3099/api/v1/system/status` → 200；
- `GET http://127.0.0.1:31800/api/v1/system/status` → 200；
- `standalonePort=31800`，`standaloneRunning=true`；
- `GET /models` 返回 dsh 默认 provider 列表；
- `POST /sessions` → 201，返回 sessionId；
- `POST /sessions/:id/prompt-stream` 返回：
  - `event: connected`
  - `event: turn_end`，错误为 `MISSING_CREDENTIAL`
  - `event: done`
- 说明插件、HTTP 路由、SSE、session 创建链路均正常；模型失败是预期结果。

### 6.4 未完成项

- 尚未接 host model-proxy + 假 upstream；
- 尚未接真实 OpenCode Go / 其他模型凭据；
- 尚未验证 cancel、questions、并发、重启恢复、UDS tunnel；
- 尚未把 web profile 的 model-proxy patch 纳入 broker 自动配置。

## 7. 当前实施进展（2026-12-03）

- 新增 `dsh + Web Service（Secretary/Worker 推荐）` recipe：
  - sandbox 创建时安装 `@deepseek-ai/dsh@0.2.2-rc.5`；
  - 同装 `pnpm@11.22.0` 与 `dsh-web-service@0.8.1`；
  - 自动初始化 dsh web profile，并按 `cwd=/workspace` 启动 `dsh web --host 0.0.0.0 --port 4096 --no-open`；
  - runtime mode 为 `http`，健康检查 `/api/v1/system/status`。
- 预构建镜像路径会把 dsh web profile seed 到 `/opt/she/agents/dsh-web/current/dsh-home`，启动时复制到持久 `/home/agent/.dsh`。
- broker 的 dsh model-proxy 配置现在同时写 `profiles/headless/cordis.patch.yml` 和 `profiles/web/cordis.patch.yml`。
- control-plane 新增 dsh-web-service HTTP/SSE adapter：
  - session create/resume；
  - prompt SSE 映射到 text/reasoning/tool/usage/turn-end；
  - cancel/status/health；
  - model discovery。
- 已补单测：dsh-web adapter SSE、dsh HTTP driver、recipe/install、web profile patch。


### 7.0 dsh web 默认工作区修正

`dsh-web-service` 的 `defaultCwd` 文档语义是“留空取 `process.cwd()`”。容器自身
没有设置 WorkingDir，直接启动时 `process.cwd()` 是 `/`，不是 `/home/agent`。
SHE 的 dsh-web adapter 创建会话时会显式传 `cwd=/workspace`，但直接调用
dsh-web-service `/sessions` 的测试/第三方客户端可能得到 `/`。

因此 dsh-web recipe 的 runtime command 现在会先 `cd /workspace` 再 `exec dsh web`。
`/home/agent` 是持久 HOME（`~/.dsh`、`~/.agents`、配置等），不是默认项目工作区；
`/workspace` 才是 sandbox 工作区。

### 7.1 完整 E2E 结果（2026-12-03）

已用 `she-agent-dsh-web:e2e-latest` 预构建镜像跑通完整链路：

```text
HostModelProxy (host credential: sk-e2e-*)
  → model-proxy sidecar + Unix socket tunnel
  → sandbox 内 dsh-web-service /api/v1
  → DshWebAgentAdapter
  → fake OpenAI-compatible upstream
```

验证结果：

- sandbox 创建时 dsh + pnpm + dsh-web-service 均安装并启动；
- broker 同时写入 `profiles/headless/cordis.patch.yml` 与 `profiles/web/cordis.patch.yml`；
- `/api/v1/system/status` 通过 UDS tunnel 返回 200；
- dsh web 的 provider 列表出现 `she-proxy`；
- 通过 DshWebAgentAdapter 创建 session、发送 prompt；
- SSE 映射得到 `text-delta: "OK"`、`usage`、`turn-end: completed`；
- 上游收到宿主注入的 `Authorization: Bearer sk-e2e-*`；
- sandbox 环境变量中没有原始 provider key 或 capability token；
- Web profile patch 中没有 secret；
- sandbox 销毁后测试数据清理。

这说明 `dsh + Web Service` 已具备作为 secretary/worker HTTP runtime 的最小闭环能力。

## 8. 下一步实施建议

1. 先做一个 **假 upstream + HostModelProxy** 的闭环：不依赖真实 key，验证 dsh-web-service 能通过 she-proxy 完成一次 prompt。
2. 再把 sandbox 内 `profiles/web/cordis.patch.yml` 的 managed provider 配置补上；当前 broker 的 dsh auto-config 只写 `profiles/headless/cordis.patch.yml`。
3. 通过现有 Agent HTTP UDS tunnel 暴露 `31800`，在 sandbox 外跑 curl/SSE 测试。
4. 最后再接真实 OpenCode Go key，并只把它放在宿主 credential store，不进入 sandbox。
5. 如果这些测试通过，再评估是否把 `dsh-web-service` 作为 SHE dsh runtime 的 HTTP 面，还是仅作为验证工具。

## 9. 风险

- `dsh-web-service` 是社区插件，不是 DeepSeek 官方 API；
- npm 最新 `0.8.1`，GitHub 仓库 package.json 已到 `0.9.0`，存在版本漂移；
- dsh 0.2.2-rc.5 与插件声明的已验证版本不完全一致；
- 默认情况下业务 API 可能无鉴权，测试网络必须隔离；
- 如果直接用容器端口映射到非 loopback，需要额外认证和网络策略；
- 不应把真实 API key 传进 sandbox 作为最终方案。
