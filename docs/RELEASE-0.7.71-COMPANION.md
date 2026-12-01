# SHE companion 0.7.71（SHE App Shell）发布说明

> Release：`v0.7.71-companion.1`
> Core：`0.3.50`
> 日期：2026-12-01

## dsh headless model-proxy profile patch

model-proxy sandbox 中的 dsh 现在可以自动获得可用的 headless profile：

```text
/home/agent/.dsh/profiles/headless/cordis.patch.yml
```

Broker 只管理：

- `llm-pi-ai.providers.she-proxy`；
- 缺失的 `agent-default-model`；
- 已有且指向 `she-proxy` 的默认模型在 allowed models 变化时更新。

不会覆盖：

- 用户已有其他 `llm-pi-ai` providers；
- 用户已有 `agent-default-model`；
- 其他插件配置；
- 已有 YAML 注释。

YAML 非法、重复 managed plugin id 或结构异常时 fail closed，返回
`preserved` 且不修改原文件。

## 真实 dsh runtime smoke

新增：

```sh
pnpm e2e:dsh-model-proxy
```

真实 Docker 验证：

- dsh `0.2.2-rc.5` prebuilt image；
- headless 配置 composition；
- `dsh --profile headless "<task>"` 真实执行；
- sidecar 从宿主 credential store 注入 provider key；
- sandbox 环境不出现 provider key 或 capability token；
- fake OpenAI-compatible 上游收到 managed model 和真实 host credential。

## 主容器 /tmp exec 修正

真实 smoke 发现 dsh native-addon loader 会在 `os.tmpdir()` 生成并 dlopen 原生
缓存。主容器 `/tmp` 原先为 `noexec`，导致：

```text
No usable native binding found for node-addon-require-builtin-linux-x64-gnu
```

主容器 `/tmp` 改为：

```text
rw,exec,nosuid,size=256m
```

主容器本身就是不受信 workload，可执行 `/workspace` 与 `/home/agent` 中的 agent
代码；`/tmp` 仍是隔离、限容、`nosuid` 的 tmpfs，rootfs 只读、cap-drop ALL、
no-new-privileges 不变。model-proxy sidecar `/tmp` 继续 `noexec`。

## Agent 诊断

dsh diagnostics 新增 `profile-patch` check，并显示：

- profile patch status/path；
- `modelProxyMode: managed-profile-patch`；
- provider key 不进入诊断结果或 sandbox。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.71-companion.1
code:    9554015
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-companion-0.7.71.tar.gz
bytes:  802589
sha256: bb564e66c4b3f46f735cc4d0c3be512de5726cdbb847156215be21fbd67e9470
```

```text
file:   she-launcher.mjs
bytes:  32660
sha256: 16fd7b8f5f90dff4652b6a7349c8c5b95e6e6ee85b0c6db49da63f7cf79e0bd9
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 68 files / 323 tests
build:companion + bundle verify             ✓
real Docker dsh headless model-proxy smoke  ✓
real Docker model-proxy / recreate E2E      ✓
```
