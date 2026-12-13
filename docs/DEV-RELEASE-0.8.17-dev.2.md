# SHE dev release 0.8.17-dev.2 / core 0.4.14-dev.2

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-11
> Companion: `0.8.17-dev.2`
> Core: `0.4.14-dev.2`
> 状态：全功能 dev 基线 + 全项目审核修复，作为集中测试基线。

## 主题

本版不拆分功能线，统一以 full-dev 全功能集作为测试对象；审批/任务、Group Backup、
Flat Team、Agent model、conversation route、work scheduler 等能力保持在同一个基线。

## 审核修复

- 修复 ApprovalGrant 多 Grant 场景下只尝试第一个候选、导致有效 Grant 被忽略；
- 修复并发审批可能突破 ApprovalGrant `maxUses` 的竞态；
- 审批解析失败时幂等释放预留 Grant 使用次数；
- AgentRun `outputMessageIds` 改为 EventStore 持久事件 ID；
- 增加 Grant 并发、失败回滚、Grant 选择与 AgentRun 审计 ID 回归测试。

详见 `docs/CODE-AUDIT-2026-12-11.md`。

## 验证

```text
tsc -b                          ✓
vitest run                      ✓ 159 files / 773 tests
apps/pwa vue-tsc                ✓
apps/pwa vite build             ✓
core bundle smoke               ✓
companion bundle verify         ✓
```

## Release assets

```text
Build ID: 20261211094200
Release commit: b7b6779bc8551a28727389bebfff4d9a85fa46a6

she-core-0.4.14-dev.2.tar.gz
sha256: fade320c7e5dffdfb75d46e33cdd0c2348bd4d274a3a02012d27efb28e26e0fb
bytes: 340998

she-companion-0.8.17-dev.2.tar.gz
sha256: 6a4da643078a464a4a6dd1366368c3785b8b752f800b19b487e609f9ff6b6c83
bytes: 964913

she-launcher.mjs
sha256: ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef
bytes: 36006
```

## 已知边界

- bundled feishu4dsh connector 仍为已审核的 `0.26.3`；feishu4dsh 侧正在准备新版 standalone connector release。
- 待 feishu4dsh 发布可校验的 connector 资产后，SHE 再增加 pinned `0.27.x` 条目并单独验证安装/事件/审批链路。
- 真实 Feishu App、真实百度账号断点续传/删除权限、真实 Docker 审批 E2E 仍需后续验证。
- 公共 packages `@she/protocol 0.1.3` / `@she/client 0.1.4` 仍是独立发布列车。
