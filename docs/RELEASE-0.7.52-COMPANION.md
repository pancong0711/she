# SHE companion 0.7.52（SHE App Shell）发布说明

> Release：`v0.7.52-companion.1`
> Core：`v0.3.37-core.1`
> 日期：2026-12-01

## Model-proxy sandbox 创建修复

### Sidecar 镜像缺失时自动本地构建

此前 broker 对固定的 local-only sidecar 镜像标签执行 Docker pull；在镜像尚未构建或 registry 被限制时会看到：

```text
docker pull ... she-model-proxy-sidecar:0.1.0 ... registry-1.docker.io ... i/o timeout
```

现在：

- 先检查 sidecar 镜像是否已存在；
- 不存在时优先使用本地 `SHE_MODEL_PROXY_SIDECAR_BASE_IMAGE`（默认 `she-sandbox-node:24.04`）；
- 该 base 不存在时，使用当前 sandbox 已拉取的镜像作为 base；
- 通过 `docker build --pull=false --network none` 在本地构建 sidecar；
- 构建失败时 fail closed 并返回可操作错误；
- 不再把 `she-model-proxy-sidecar:0.1.0` 当作 Docker Hub 公共镜像拉取。

### Agent recipe + model-proxy

创建带 Agent recipe 的 sandbox 时，网络不再被 recipe 强制覆盖为 egress：

- 可以选择 model-proxy；
- 显示 Base URL、allowed models、请求/token/费用预算和 credential 字段；
- model-proxy 使用 internal network，无法访问 npm registry；
- 选择 recipe 时必须使用已预装 Agent 的镜像，并勾选“镜像已预装该 Agent（跳过安装）”；
- PWA 使用 recipe runtime command，不再运行容器内 bootstrap installer；
- 未预装时健康检查/诊断会失败，不会误报安装成功。

### 字段说明与默认值

- `Base URL` 是模型供应商地址，例如 OpenAI 使用 `https://api.openai.com`，不是完整 `/v1/chat/completions`；
- `Max requests` 是模型 HTTP 请求次数，不是 bash/tool 调用次数；
- `0` 表示不限制，长任务建议使用 0 或较高值，并配合 token/费用预算；
- 默认值从 100 调整为 1000；
- Credential 下拉每一项都是宿主机保存的一条 API key；同一个 key 可分配给多个 sandbox，只有一个时也可继续使用。

### Agent 安装按钮

Sandbox 已有已验证 Agent 安装时：

- 隐藏“安装 Agent”按钮；
- 显示 `Agent 已安装` 状态；
- 仍保留执行命令、复制 docker exec 等工具。

检测来源：

- companion agent 安装版本注册表；
- 对 sandbox runtime 对应 recipe 执行 `command -v` 验证。

## 发布状态

```text
companion release: https://github.com/pancong0711/she/releases/tag/v0.7.52-companion.1
core release:      https://github.com/pancong0711/she/releases/tag/v0.3.37-core.1
target commit:     ff2a35f263f32bfedd68dbfaa6445d624b5fa037
Pages manifests:   deployed
online SHA:        companion/core verified
PWA asset:         preinstalled-agent mode / maxRequests=0 / installed-agent state verified
```

## 发布产物

```text
companion file:   she-companion-0.7.52.tar.gz
companion bytes:  785967
companion sha256: 377031e2baa12ecd3854ac9179f5522151bfe0a1baf5aac955a2cf28874a76ba

core file:        she-core-0.3.37.tar.gz
core bytes:       97344
core sha256:      2a5e8e8ac63a3ecc57d5a5353eba5024e127d895dcf1918139dc10974f4498a1
```

## 验证

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 64 files / 286 tests
build:core                                  ✓
build:companion + bundle verify             ✓
real rootless Docker E2E                    ✓
  deleted sidecar image                    ✓
  on-demand sidecar build                   ✓
  full model-proxy flow                     ✓
```
