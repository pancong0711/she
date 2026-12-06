# SHE companion 0.8.10（SHE App Shell）发布说明

> Release：`v0.8.10-companion.1`
> Core：`0.4.7`（本次无 Core 变更）
> 日期：2026-12-04
> 通道：stable

## 修复 connector 状态端口冲突导致的快速重启循环

现场日志：

```text
fatal: listen EADDRINUSE: address already in use 127.0.0.1:9190
exited code=1 signal=null
```

并每约 2 秒重复一次。原因是 companion 重启或历史进程残留后，旧 DingTalk connector
仍占用 9190；新的 companion-managed 进程启动时无法绑定状态端口，`on-failure` 策略
又不断重试。

0.8.10 在启动 connector 前增加状态端口预检：

- 探测 connector `statusEndpoint`；
- 若端口被**同一个 connectorId 的残留进程**占用：
  - 从 `/status` 读取进程 PID；
  - 先 SIGTERM，必要时 SIGKILL；
  - 确认端口释放后启动新进程；
- 若端口被其他 connector 或无关进程占用：
  - fail closed，不再 spawn；
  - 明确显示占用者，停止快速重启循环；
- 端口释放检查有超时，避免永久卡住。

## 回归测试

新增覆盖：

- 回收同一 connector 的残留进程；
- 其他 connector 占用端口时不 spawn；
- 永久端口冲突时不再进入 tight restart loop。

验证：

```text
tsc / vue-tsc 通过
Vitest 82 files / 423 tests 通过
```

## 发布产物

```text
file:   she-companion-0.8.10.tar.gz
bytes:  917170
sha256: 04e853dce981735eafa4c2e22867d0bbad273628db46cabab1387345c6ad0b9b

file:   she-launcher.mjs
bytes:  34777
sha256: 75d0a79127c7379e8d4e3d22ea54228834c7833d3fa8a9583e94d1a05c4ca978
```
