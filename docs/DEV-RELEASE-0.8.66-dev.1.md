# SHE dev release 0.8.66-dev.1 / core 0.4.63-dev.1

> Channel: `dev`
> Companion: `0.8.66-dev.1`
> Core: `0.4.63-dev.1`
> 主题：共享工作区策略解除调用绑定修复
> 状态：准备发布。

## 发布内容

### 1. 修复策略解除的 broker receiver 丢失

- `SharedWorkspaceService.detachPolicy()` 原先把 `this.deps.broker.detachSharedMountsPolicyOnly` 解构成局部函数后直接调用，导致 `SandboxBrokerClient` 方法内的 `this` 为 `undefined`，在读取 `this.requestJson` 时抛出：
  `Cannot read properties of undefined (reading 'requestJson')`。
- 现在对可选 broker 方法显式 `.bind(this.deps.broker)`；策略解除请求可以正常到达 broker，并沿用既有停止/活跃任务/force 安全门。
- 修复后，被旧共享挂载阻塞的 sandbox 可在停止后执行 policy-only detach，移除 `spec.sharedMounts` 并删除旧容器、保留 sandbox 记录与持久数据、标记 `pendingRecreate`；随后即可删除旧共享资源，无需删除整个 sandbox，也无需绕过 image pin 校验。

### 2. 回归测试

- 新增 `SharedWorkspaceService` regression test，使用依赖 `this` 的 broker 方法模拟 `SandboxBrokerClient` 的 `this.requestJson()` 调用，验证 policy-only detach 保留 receiver。
- 原有测试桩使用箭头函数，无法暴露 receiver 丢失；回归测试在修复前可稳定复现 `Cannot read properties of undefined (reading 'requestJson')`。

## 验证

待构建与校验后写入。

## 产物校验值

待构建后写入。

## 安装与更新

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Pages dev channel：

```text
https://pancong0711.github.io/she/dev/core-release-manifest.json
https://pancong0711.github.io/she/dev/companion-release-manifest.json
```

Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## 发布状态

- 准备发布。

## 兼容性与已知限制

- 本次仅修复 control-plane 的 broker 方法 receiver 绑定；不修改 gateway/companion/broker wire 契约、shared resource 删除语义或 Agent image identity fail-closed 校验。
- 共享资源仍不能在仍被 sandbox `spec.sharedMounts` 引用时直接删除；需要先正常 unbind 或执行 policy-only detach。
- 本地镜像 tag 与 sandbox image pin 漂移时，普通 unbind/rebind/recreate 仍会拒绝；policy-only detach 不触发 recreate，后续重建前需显式确认当前镜像身份。
- core `0.4.63-dev.1` 仅随 dev 通道统一版本号，无新增 schema 或运行时代码变更。
