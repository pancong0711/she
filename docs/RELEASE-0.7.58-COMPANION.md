# SHE companion 0.7.58（SHE App Shell）发布说明

> Release：`v0.7.58-companion.1`
> Core：`0.3.41`（无变更）
> 日期：2026-12-01

## 预装 Agent 镜像构建

model-proxy + Agent recipe 需要预装 Agent。只使用普通 `node:24-bookworm` 时不会包含 `opencode`，
容器启动会因 `exec: opencode not found` 自动 stopped。

新增 companion job：

```text
agent-image-build
```

输入：

```json
{
  "agentId": "opencode",
  "version": "2.4.2",
  "baseImage": "docker.m.daocloud.io/library/node:24-bookworm",
  "tag": "she-agent-opencode:2.4.2"
}
```

行为：

- 检查/拉取本地 base image；
- 生成临时 Dockerfile；
- 固定 recipe package/version 安装 Agent；
- 写入 `/home/agent/.agents/<agent>/<version>`；
- 创建 `/home/agent/.local/bin/<binary>`；
- 构建 `she-agent-<kind>:<version>` 本地镜像；
- 通过 companion job events 流式返回 build 日志。

## PWA 创建表单

model-proxy + Agent recipe 表单新增：

```text
构建预装 opencode 的本地镜像
```

点击后：

- 流式显示 Docker build 日志；
- 成功后自动切换镜像字段和“预装 Agent”模式；
- 创建前继续通过 broker `agent-check` 验证 binary。

## 真实 Docker smoke

```text
base image: she-sandbox-node:24.04
agent: opencode@2.4.2
tag: she-agent-opencode:e2e-test
result: docker build succeeded
opencode path: /home/agent/.local/bin/opencode
```

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.58-companion.1
target:  d6fb78999975ce6ab932c4eae553f1445c5c98ca
Pages:   deployed / online SHA verified
PWA:     preinstalled agent image builder verified
```

## 发布产物

```text
file:   she-companion-0.7.58.tar.gz
bytes:  791266
sha256: c6c1b8a4e6e6b01e9896211fc1d810148051f7ca175dd24666566cc4ddba78db
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 65 files / 295 tests
build:companion + bundle verify             ✓
real Docker agent-image-build smoke         ✓
```
