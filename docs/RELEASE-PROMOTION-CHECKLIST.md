# SHE dev → stable 发布晋级与回滚清单

> 适用范围：Companion / Core 从 `dev` 晋级到 `stable` 前的固定门禁。
> 相关审核：`docs/CODE-AUDIT-2026-12-16-FULL-PROJECT.md`。

## 1. 发布前门禁（必须全部通过）

- [ ] 版本一致性：`pnpm release:check-versions` 通过，Companion/Core/SDK 版本一致。
- [ ] 类型检查：`pnpm typecheck` 通过。
- [ ] 单测与构建：`pnpm test` 全部通过（含 runtime sidecar 资产构建）。
- [ ] PWA 构建：`pnpm pwa:build` 通过。
- [ ] 发布卫生：`pnpm security:check` 通过，未提交密钥、私有文件或调试产物。
- [ ] 第三方归因：`pnpm notices:check` 通过，日期字段不得随运行日抖动。
- [ ] Git 差异检查：`git diff --check` 无空白/冲突标记。
- [ ] 变更审计：确认 `CHANGELOG.md`、`docs/TASKS.md` 和发布说明已更新。

## 2. 真实环境验证

- [ ] 至少一个真实 Docker runtime sidecar（OpenCode / dsh / Qwen / Qoder）通过 `pnpm e2e:runtime-sidecars`。
- [ ] Model Proxy Docker E2E：`pnpm e2e:model-proxy` 通过，且 capability token 未泄漏到日志或 sandbox。
- [ ] Team MCP 闭环：Coordinator 委派 → Worker 执行 → `task.report` 投递成功。
- [ ] 飞书/钉钉至少一条真实 Connector 链路：消息、命令、事件流、审批回复均正常。
- [ ] 浏览器布局 smoke：CI 中 `SHE_REQUIRE_PWA_LAYOUT=1` 无跳过、无溢出/控制台异常。
- [ ] 备份与恢复：完整 SHE 状态 bundle 可生成、可校验，恢复 staging 流程成功。
- [ ] Windows/macOS 冒烟（至少启动、路径、Socket 长度与升级流程）。

## 3. 发布与晋级

- [ ] 将 `dev` 验证通过的提交打 tag，生成 Companion/Core bundle 与 manifest。
- [ ] 用 `scripts/install-core-bundle.sh`、`scripts/install-companion.sh` 在干净目录验证安装。
- [ ] 发布 manifest 的 sha256、版本、commit 与构建产物一致。
- [ ] stable 发布说明中明确：多 Agent 团队是否仍为受控试点，以及已知限制。

## 4. 回滚

- [ ] 保留上一 stable 的 Companion/Core bundle 与 manifest。
- [ ] 升级前生成一次完整本地状态备份（含 `she.db`、`approvals.db`、`group-backups.db`、配置和凭据目录）。
- [ ] 失败时优先切回上一版本；仅在确认 schema 不兼容时按备份恢复，不在故障节点上执行不可逆迁移。
- [ ] 回滚后检查 worker/scheduler/connector 状态与事件 cursor；如出现 `cursor_expired`，客户端走 snapshot 重建。
