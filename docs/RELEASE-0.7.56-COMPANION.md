# SHE companion 0.7.56（SHE App Shell）发布说明

> Release：`v0.7.56-companion.1`
> Core：`v0.3.40-core.1`
> 日期：2026-12-01

## 创建前验证预装 Agent

model-proxy sandbox 只有 internal network，不能在容器内访问 npm registry。带 Agent recipe 时必须使用已预装 Agent 的镜像。

新增 broker：

```text
POST /v1/images/agent-check
```

broker 会：

- 确认镜像已在本地；
- 使用 `docker run --rm --pull=never --network none --read-only --cap-drop ALL`；
- 执行 `command -v <agent-binary>`；
- 返回 binary 是否存在。

PWA 在创建 model-proxy + recipe sandbox 前强制执行该检查。binary 不存在时直接阻止创建，避免容器启动后因 executable 缺失而自动 stopped。

Sandbox 卡片同时展示容器 `lastError`，例如：

```text
container exited with code 127
```

## OpenCode Go 预设修正

OpenAI Chat Completions 兼容路径修正为：

```text
https://opencode.ai/inference/go/openai/v1
```

继续自动生成：

```text
x-opencode-session: <stable-uuid>
```

## Model Access 解绑与删除

新增：

```text
POST /v1/sandboxes/:name/model-proxy/detach
```

- 取消勾选当前 key 会 revoke capability、删除 token、停止 sidecar；
- sandbox 进入 `detached` 状态；
- 重新勾选任一 key 会签发新 capability 并恢复 sidecar；
- 删除 API key 时：
  - 仅当关联 sandbox 都已停止，PWA 会自动 detach 后删除；
  - 有 running sandbox 时阻止删除并要求先停止或改配。

## 发布状态

```text
companion release: https://github.com/pancong0711/she/releases/tag/v0.7.56-companion.1
core release:      https://github.com/pancong0711/she/releases/tag/v0.3.40-core.1
target commit:     89695041a27077c4b42991dd050a3f9ad80c1a48
Pages manifests:   deployed
online SHA:        companion/core verified
PWA asset:         OpenCode Go URL / lastError / detached verified
```

## 发布产物

```text
companion file:   she-companion-0.7.56.tar.gz
companion bytes:  789588
companion sha256: 2ab75a0f759b5ce8212bee45b2438502538af46da423c0afb14b22222a32e8ba

core file:        she-core-0.3.40.tar.gz
core bytes:       99359
core sha256:      f0057e57465f3fbd69f4c299c2071d7b2616a5419e8ff070b3e6f07cedd80f82
```

## 验证

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 65 files / 294 tests
build:core                                  ✓
build:companion + bundle verify             ✓
real rootless Docker E2E                    ✓
  agent binary probe                        ✓
  detach / reattach                         ✓
  token repair                              ✓
  OpenCode Go path/header                   ✓
```
