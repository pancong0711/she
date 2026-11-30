# SHE core 0.3.31 发布说明

> Release：`v0.3.31-core.1`
> 日期：2026-11-30

## dsh command runtime

新增：

```text
@she/agent-dsh
apps/control-plane/src/agent-runtime/dsh-driver.ts
```

实现：

- `dsh --profile headless "<job>"` one-shot prompt；
- broker exec stdin prompt staging；
- stdout 最终答案映射为 text-delta + turn-end；
- health / diagnostics；
- profile 目录存在性检查；
- 不读取或回显 provider secret。

限制：

- 当前没有原生 session resume；
- 不支持 SHE model override；
- 不支持运行中 cancel；
- one-shot session 仅作为 SHE 逻辑 session 分组。

## Driver diagnostics

`SandboxDriverDiagnostics` 新增：

```ts
supportsModelOverride: boolean
```

配置了不支持的 model override 时，diagnostics 会明确 warn，而不是声称已应用。

## Hermes ACP

Hermes 提供 ACP stdio server，但当前 broker exec 是一次性命令通道，无法维持双向 JSON-RPC 长连接。因此 Hermes 保持 `install-only`，等待 broker process/session transport。

## 验证

```text
tsc -b                         ✓
Vitest                         ✓ 57 files / 241 tests
core bundle build              ✓
```
