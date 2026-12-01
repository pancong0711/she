# 本机 Credential Store

> 日期：2026-11-30
> 状态：文件后端、host model proxy、sidecar 网络、配额/审计、PWA API key 分配已实现
> 关联：`docs/ADR-0006-model-credential-boundary.md`

## 1. 范围

本阶段先把 provider secret 从 sandbox 移到宿主用户目录，并提供只读 metadata CLI。

当前实现：

```text
@she/credential-store
  FileCredentialStore

CLI:
she credential set <id> --provider <provider> [--label <label>]
she credential list
she credential remove <id>

PWA:
Model Access（侧边栏独立页面）
  - 保存/更新/删除宿主 API key
  - 只读 metadata 列表，secret 不回显
  - 勾选分配给一个或多个 model-proxy sandbox
  - 查看 capability request/token usage
```

当前未实现：

- OS keychain backend；
- 费用级预算与 provider price table；
- OS keychain backend；
- Windows/macOS sandbox 真机验收。

## 2. 存储位置与权限

默认目录：

```text
$SHE_CONFIG_HOME/credentials/
或
$SHE_HOME/config/credentials/
或
~/.config/she/credentials/
```

可通过以下环境变量显式覆盖：

```text
SHE_CREDENTIAL_ROOT
```

安全属性：

- 目录 0700；
- credential 文件 0600；
- 一个 credential 一个 JSON 文件；
- 写入使用临时文件 + rename，避免半文件；
- 读取拒绝 symlink；
- 读取时若发现权限过宽，会收紧到 0600；
- `list()` 只返回 metadata，不返回 secret；
- CLI 不从 argv 读取 secret。

文件内容示例（**不要提交或打印**）：

```json
{
  "schema": 1,
  "id": "openai-main",
  "provider": "openai",
  "label": "Main",
  "backend": "file",
  "secret": "<secret>",
  "createdAt": 0,
  "updatedAt": 0
}
```

## 3. CLI 使用

推荐通过 stdin 输入 secret：

```sh
printf '%s' "$OPENAI_API_KEY" | \
  she credential set openai-main --provider openai --label "OpenAI main"
```

也可以直接运行：

```sh
she credential set openai-main --provider openai
```

TTY 模式下 CLI 会关闭回显读取 secret。

查询只返回 metadata：

```sh
she credential list --json

she credential remove openai-main
```

PWA 中也可以：

```text
Model Access → 新增 API Key
```

PWA 只显示 id/provider/label/updatedAt，不回显 secret。secret 提交后不会写入浏览器 localStorage、task、event 或 artifact。

不要：

- 把 secret 放在 CLI 参数；
- 把 secret 写进 shell history；
- 把 credential 文件放到 sandbox 可读的 workspace；
- 把 credential JSON 输出到日志、artifact 或 PWA。

## 4. 与 sandbox 的关系

本阶段 credential store 只在宿主侧使用，还没有自动注入 sandbox。

目标链路仍是：

```text
sandbox agent
  → opaque per-sandbox capability
  → host model credential proxy
  → 读取 host credential store
  → 注入 provider Authorization
  → provider API
```

`@she/model-proxy` 已实现 host-side proxy、capability 持久化/额度/审计，以及 `model-proxy` internal Docker network + sidecar。`SandboxSpec.modelProxy` 可让 broker 自动签发 capability；token 只写入 sidecar 独占的 0600 文件并在转发时注入，sandbox 不接触真实 provider key，也不持久化 token。详见 `docs/MODEL-CREDENTIAL-PROXY.md` 和 `docs/ADR-0008-model-proxy-sidecar-network.md`。agent provider 配置文件自动改写仍未完成。

## 5. Companion API

```text
GET    /api/credentials
POST   /api/credentials
DELETE /api/credentials/:id
```

Model Access 页面还会读取 control-plane capability metadata 与 sandbox broker 列表，并通过
`POST /v1/sandboxes/:name/model-proxy/assign` 把 sandbox 重新绑定到另一条宿主 key。
这个操作只改变宿主 sidecar 的 opaque capability 元数据，不改变 sandbox 中的 token/endpoint。

取消勾选当前 key 会调用：

```text
POST /v1/sandboxes/:name/model-proxy/detach
```

解绑会 revoke capability、删除 token 并停止 sidecar；sandbox 进入 `detached` 状态，重新勾选任一 key 会签发新的
capability 并恢复 sidecar。删除 API key 时：

- 全部 assigned sandbox 都已停止时才允许自动 detach 后删除；
- 只要还有 running sandbox，PWA 会阻止删除并要求先停止或改配；
- 解绑后的 sandbox 在重新分配 key 前不能访问模型，但仍保持其他 sandbox 数据。

- `GET` 只返回 metadata 和 store path；
- `POST` 需要 `x-she-local-action: 1`；
- `DELETE` 需要 `x-she-local-action: 1`；
- secret 不进入 response；
- 请求 body 有大小限制。

## 6. 后续阶段

1. control-plane admin API：
   - `GET /v1/admin/model-credentials` 只返回 id/provider/backend/available；
   - 不提供 secret 读取。
2. sandbox proxy 网络接入：
   - 已完成 internal Docker network + sidecar + Unix socket；
   - 已完成 header 注入、日志脱敏、请求额度、usage 和持久化；
   - 已完成 capability 自动签发/撤销/轮换/rebind 与 agent provider 自动配置。
3. PWA Model Access：宿主 key 管理、多 sandbox 勾选分配、usage 展示。
4. OS keychain backend、费用预算和 provider price table。
