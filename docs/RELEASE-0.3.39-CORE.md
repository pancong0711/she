# SHE core 0.3.39 发布说明

> Release：`v0.3.39-core.1`
> 日期：2026-12-01

## Upstream Headers

Model proxy capability 新增：

```json
{
  "upstreamHeaders": {
    "x-opencode-session": "stable-session-id"
  }
}
```

- 仅允许非 secret headers；
- 禁止 authorization/host/cookie/hop-by-hop 覆盖；
- proxy 注入并覆盖 sandbox 同名 header；
- capability rebind 保留 headers；
- OpenCode Go 使用 `https://opencode.ai/inference/go/openai/v1` 和 `x-opencode-session`。

## Start Token Repair

stopped model-proxy sandbox 再次 start 时：

1. 检查 sidecar capability token 文件；
2. 缺失时 rotate 现有 capability；
3. 原子重建 token 文件；
4. 启动 sidecar；
5. 启动 sandbox；
6. 任一步失败则停止 sidecar 并保留可重试状态。

审计新增 `sandbox.model_proxy_token_repaired`。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.39-core.1
target:  03fb19c3964562e2e0a6ce3b03c0e18d1be4d670
Pages:   deployed / online SHA verified
```

## 发布产物

```text
file:   she-core-0.3.39.tar.gz
bytes:  98402
sha256: ee5b10ffad0615a7867c62670215954db4fabf72e4315b1d4cac25937f4ba27f
```

## 验证

```text
tsc -b                                      ✓
vitest                                      ✓ 64 files / 289 tests
build:core                                  ✓
real rootless Docker E2E                    ✓
```

E2E 覆盖 OpenCode Go base path、session header、credential rebind、token 删除后 stop/start 自修复、后续请求和 sidecar health。
