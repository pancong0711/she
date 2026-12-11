# SHE dev release 0.8.17-dev.3 / core 0.4.14-dev.3

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-11
> Companion: `0.8.17-dev.3`
> Core: `0.4.14-dev.3`
> 状态：全功能 dev 基线 + 集中测试风险收口。

## 主题

本版在 `0.8.17-dev.2` 全功能测试基线之上，继续修复集中测试前识别的已知风险。

## 修复

- WorkTask execute 默认幂等：
  - 并发首次执行共享稳定幂等键；
  - `needs_attention` 重跑使用上一次 Agent Task ID 派生新幂等键；
  - 当前 Agent Task 仍活跃时拒绝重复执行。
- Group Restore approve/reject 身份收口：
  - 复用 approval principal resolver 和 signed actor HMAC；
  - 未配置身份、身份解析失败或非 user principal 时 fail closed。
- 新增 WorkTask 幂等与 Group Restore 身份回归测试。

## feishu4dsh connector 复核

`connector-v0.27.2` 已发布，但当前 tarball 缺少 `lib/` 入口文件，且
`SHA256SUMS` 引用了临时绝对路径，SHE 暂不纳入 pinned allowlist。详见
`docs/20261211-复核-feishu4dsh-connector-0.27.2.md`。

## 验证

```text
tsc -b                          ✓
vitest run                      ✓ 161 files / 780 tests
apps/pwa vue-tsc                ✓
apps/pwa vite build             ✓
core bundle smoke               ✓
companion bundle verify         ✓
```

## Release assets

```text
Build ID: 20261211113500
Release commit: e55dc3711544b2a5f3a161ef6b08e53031526a1d

she-core-0.4.14-dev.3.tar.gz
sha256: ab0d93afc44a7d1b4c4b2afbbd27deef8fecb524d9fdd5491d2397107087f976
bytes: 341515

she-companion-0.8.17-dev.3.tar.gz
sha256: 89ff8f948ed46ca0837fc3885ed129a4a065c016cd2fec20e9a98bd5cf66fc03
bytes: 965283

she-launcher.mjs
sha256: ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes: 36006
```

## 已知边界

- bundled feishu4dsh connector 仍为已审核的 `0.26.3`；0.27.2 待上游修复 tarball 后另行验证。
- 真实 Feishu App、真实百度账号、真实 Docker 审批 E2E 仍需后续验证。
