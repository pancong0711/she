# SHE core 0.3.45 发布说明

> Release：`v0.3.45-core.1`
> 日期：2026-12-01

## Agent 镜像检查与 model-proxy 配置

- broker `checkImageBinary` 显式设置 `/home/agent/.local/bin` PATH，修复 Debian / Node 官方镜像 login-shell PATH 重置导致的 Agent binary 假阴性；
- `agent-check` 返回 `she.agent.model-proxy`、build schema、image ID 等非 secret metadata；
- sandbox model-proxy 环境新增 OpenAI/DeepSeek compatible 非 secret aliases：
  - `OPENAI_BASE_URL` / `OPENAI_API_KEY`
  - `DEEPSEEK_BASE_URL` / `DEEPSEEK_API_KEY`
  
  值均为 sidecar placeholder，真实 provider key 与 capability token 仍只在宿主/0600 sidecar 文件。

新增 provider writers：

- Kimi Code：`~/.kimi-code/config.toml`，新建时写入 `providers.she-proxy` + `api_key_env=SHE_MODEL_PROXY_API_KEY`；已有配置保留；
- Pi：合并 `~/.pi/agent/models.json` provider `she-proxy`，其他 provider 保留；
- OpenCode / Qwen 原有 writer 保持不变；
- dsh 使用 env aliases + 非 secret binding，profile patch 仍需按部署配置；
- Hermes/ZCode 明确标记限制，不伪造 managed provider 支持。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.3.45-core.1
```

## 发布状态补充

```text
code:    01e69b6
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-core-0.3.45.tar.gz
bytes:  103569
sha256: a43e5f998c1aeea4fa3108435d6ae76036f8118ff2524cf1538669510556090b
```

## Verification

```text
tsc -b                                      ✓
vitest                                      ✓ 66 files / 306 tests
build:core                                  ✓
real Docker agent-image matrix              ✓
real Docker model-proxy + conversion E2E     ✓
```
