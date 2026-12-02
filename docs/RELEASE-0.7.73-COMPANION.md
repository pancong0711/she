# SHE companion 0.7.73（SHE App Shell）发布说明

> Release：`v0.7.73-companion.1`
> Core：`0.3.52`
> 日期：2026-12-02

## 修复 `invalid or expired proxy capability`

现象：

```text
Chat / Task 提交到 model-proxy + OpenCode
→ Task 失败
→ invalid or expired proxy capability
```

根因：

- model-proxy capability 默认 TTL 只有 **1 小时**；
- capability 过期后 control-plane 会清理记录；
- sidecar 仍保留旧 token 文件；
- broker/control-plane 原先没有自动 reissue 流程；
- 因此 sandbox 可以保持 running，但下一次模型请求必然失败。

## 新行为

### 默认 TTL 30 天

`DEFAULT_MODEL_PROXY_CAPABILITY_TTL_MS = 30 days`。临时授权仍可通过
`modelProxy.ttlMs` 显式缩短。

### rotate 同时续期

手动轮换 token 会保留 capability id、limits 和 usage，同时从当前时间重新计算完整
TTL。

### 自动 reissue

Broker 在以下时机检查 capability expiry：

- sandbox start / restart；
- model-proxy health check；
- 诊断修复；
- control-plane 为 sandbox Agent 解析 task/chat runtime 时先触发一次 health。

缺失、已过期或进入续期窗口时：

1. 通过 control-plane admin API issue 新 capability；
2. 原子替换 sidecar-only token 文件；
3. revoke 旧 capability；
4. 更新 broker registry 中的 capability id/expiresAt；
5. 写入 metadata-only audit；
6. sidecar 下一请求读取新 token，无需重启。

### PWA 可见性

Sandbox 卡片显示 capability expiry。过期或未知状态会显示 warning/error；诊断中的
`Proxy capability` 也会显示到期时间。

## 你当前 sandbox 的恢复步骤

更新到 Companion `0.7.73` + Core `0.3.52`，重启 Core 后：

1. 打开 Sandboxes；
2. 对 `sbx-3d302140` 点击“检查 Proxy 健康”或“诊断 / 修复”；
3. broker 会发现旧 capability 已失效并自动 reissue；
4. sidecar token 会原子更新，无需 recreate sandbox；
5. 回到 Chat 重试任务；
6. 如 Agents 仍显示 unhealthy，再点击“测健康”。

也可以直接点击“轮换 Proxy Token”；新版本会在轮换时同时续期。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.73-companion.1
code:    ee51a2f
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-companion-0.7.73.tar.gz
bytes:  804871
sha256: 669c998debcfc5cd5cac333f0f06a21b325308b7cabdabe70ccdf8a739f5f10a
```

```text
file:   she-launcher.mjs
bytes:  33777
sha256: c870fcbd60945308cab801314289253b2f717b0bbeebabd5409e18e95dc20b00
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 69 files / 331 tests
build:companion + bundle verify             ✓
real Docker capability reissue E2E          ✓
real Docker model-proxy / recreate E2E      ✓
real Docker long-dataRoot UDS fallback E2E  ✓
real Docker dsh headless model-proxy E2E    ✓
```
