# Qwen Code 0 `daemon-http` 维护策略

> 日期：2026-12-11
> 状态：已执行兼容性降级标记，保留回退能力

## 决策

Qwen Code 0 的默认且推荐 backend 固定为：

```text
SHE_QWEN_CODE0_BACKEND=acp
```

`daemon-http` 仅作为兼容逃生口保留：

```text
SHE_QWEN_CODE0_BACKEND=daemon-http
# 兼容别名：SHE_QWEN_CODE0_BACKEND=http
```

## 原因

- ACP 路径支持长驻 `qwen --acp`、session create/load、stream prompt、cancel、restart resume；
- ACP 路径支持 session-scoped Team MCP token 和跨 Session 并行；
- daemon-http 路径仍为串行队列，仅用于旧 Qwen daemon 或外部 API 兼容；
- 两套 backend 的事件队列、错误和 session 生命周期仍有差异，继续双维护有漂移风险。

## 当前处理

- `backend-policy.ts` 统一解析 backend 名称和别名；
- 选择 `daemon-http` 时 sidecar 向 stderr 输出结构化告警：

```json
{"event":"qwen_code0_backend_deprecated","backend":"daemon-http","message":"..."}
```

- 未知 backend 在启动时 fail closed；
- worker image 默认 env 仍为 `SHE_QWEN_CODE0_BACKEND=acp`；
- control-plane 的 `prompt-concurrency` 诊断继续报告 daemon-http 串行限制。

## 移除条件

满足以下条件后再考虑删除 daemon-http 实现：

1. 连续至少两个 dev 发布周期没有测试机依赖该路径；
2. `SHE_QWEN_CODE0_BACKEND=daemon-http` 告警在测试环境日志中不再出现；
3. ACP 路径的 Docker smoke、cancel isolation、restart resume 和双 Session 并发持续通过；
4. 在 CHANGELOG 中提前一个发布周期标记 breaking change。

在条件满足前，不删除旧 backend，避免破坏已部署 sandbox。
