# 本机 Credential Store

> 日期：2026-11-30
> 状态：文件后端、host model proxy、sidecar 网络与基础配额/审计已实现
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
Settings → 宿主模型凭据
  - 保存/更新凭据
  - 只读 metadata 列表
  - 删除凭据
```

当前未实现：

- OS keychain backend；
- sandbox agent provider 配置自动写入 proxy endpoint；
- token/费用级预算与 capability 轮换；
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
Settings → 宿主模型凭据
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
   - 已完成 header 注入、日志脱敏、请求额度和持久化；
   - 已完成 per-sandbox capability 自动签发/撤销；待完成轮换与 agent provider 自动配置。
3. OS keychain backend。
4. 轮换、审计、配额和 PWA 只读 proxy 状态。
