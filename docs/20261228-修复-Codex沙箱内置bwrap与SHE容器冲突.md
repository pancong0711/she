# 修复：Codex 内置 bwrap 与 SHE 外部沙箱容器冲突

> 日期：2026-12-28
> 分支：`fix/codex-external-sandbox`
> 关联：`apps/companion/runtime-worker-registry.mjs`、`apps/companion/sandbox-agent-recipes.mjs`

## 1. 问题

SHE 沙箱内的 Codex Coordinator 执行 shell 命令时报：

```text
bwrap: No permissions to create a new namespace, likely because the kernel does not
allow non-privileged user namespaces.
```

coordinator 初步判断为宿主内核/嵌套容器策略问题，并发现非沙箱模式下 `bwrap` 不在 PATH。
文件挂载与 `rw` 权限本身正常，问题与 Git 权限无关。

## 2. 验证与根因

### 2.1 宿主会话可正常使用 bwrap

- `/usr/bin/bwrap` 0.6.1；DSH `workspace-write` 探针退出码 0。
- `unshare --user --map-root-user true` 退出码 0；`unprivileged_userns_clone=1`、
  `max_user_namespaces=2147483647`，AppArmor 为 `unconfined`。
- 当前会话 `git ls-remote origin HEAD` 与 `git fetch --dry-run` 成功。

### 2.2 SHE 沙箱容器内不能创建嵌套 user namespace

SHE broker 以 rootless Docker + 以下参数运行 agent 主容器
（`apps/broker/src/docker-runtime.ts`）：

```text
--read-only --cap-drop ALL --security-opt no-new-privileges
```

在该容器内 `unshare --user` 返回 `Operation not permitted`；即使额外放开 `seccomp` 与
`apparmor`，rootless 容器的 uid map 仍会返回 `bwrap: setting up uid map: Operation not
permitted`。因此不能通过放宽容器安全参数修复。

### 2.3 报错来自 Codex 自带的 bundled bwrap

- `she-codex-acp-worker:0.1.0` 没有 PATH 上的 `bwrap`，这正是“非沙箱模式看不到 bwrap”的原因。
- Codex 平台包自带：
  `.../@openai/codex-linux-x64/.../codex-resources/bwrap`。
- Codex ACP 默认模式 `agent` 映射到 `workspaceWrite` sandbox policy；执行
  `exec_command` 时调用 bundled bwrap。在 SHE 等价容器内直接运行 Codex sandbox 可复现同一
  报错。
- ACP mock 探针：
  - 默认模式 `agent`：`exec_command` 状态 `failed`；
  - `INITIAL_AGENT_MODE=agent-full-access`：模式变为 `agent-full-access`，同一命令状态
    `completed`。

DSH worker 镜像不包含 bwrap，且 `@deepseek-ai/dsh-sandbox-local` 在 Linux 上按
`bwrap -> landlock` 顺序做功能探针；容器内 Landlock 探针返回 `partial` 并可用，因此 DSH
不受影响。

## 3. 修复方案

### 3.1 决策

SHE 容器本身已经是外部 OS 隔离边界（只读 rootfs、全部 capability 丢弃、
`no-new-privileges`、受限挂载和容器网络模式）。Codex 侧车不应在容器内再嵌套一层无法工作的
bwrap；应使用 Codex ACP 官方支持的 `INITIAL_AGENT_MODE` 显式选择与外部沙箱兼容的模式：

```text
INITIAL_AGENT_MODE=agent-full-access
```

同时保留环境变量覆盖能力：在支持嵌套 user namespace 的宿主上，运维可显式设置
`INITIAL_AGENT_MODE=agent` 或其他 ACP 模式。

### 3.2 改动

1. `apps/companion/runtime-worker-registry.mjs`
   - `CODEX_ACP_START_SCRIPT` 增加：
     `export INITIAL_AGENT_MODE="${INITIAL_AGENT_MODE:-agent-full-access}"`
   - Codex `runtimeEnvironment` 增加：
     `ENV INITIAL_AGENT_MODE=agent-full-access`
   - 增加注释说明容器安全边界与升级条件。
2. `apps/companion/sandbox-agent-recipes.mjs`
   - Codex recipe notes 说明 bundled bwrap 冲突与默认 `agent-full-access` 行为。
3. 单测
   - `apps/companion/tests/runtime-worker-build.spec.ts`
   - `apps/companion/tests/sandbox-agent-image-build.spec.ts`
   - `apps/companion/tests/sandbox-agent-recipes.spec.ts`
4. 文档
   - `docs/SANDBOX-AGENT-CONFIG.md` §6.6
   - `docs/AGENT-RUNTIME-RECIPES.md` Codex 段

### 3.3 非目标

- 不修改 DSH：DSH 已使用 Landlock fallback，不存在 bwrap 报错。
- 不放宽 Docker AppArmor/seccomp、不增加 `CAP_SYS_ADMIN`、不改宿主
  `kernel.unprivileged_userns_clone`。
- 不在 bwrap 失败时回退到宿主非沙箱执行；容器边界始终保留。
- 不修改当前 prompt 精简 / Codex 模型适配工作线。

## 4. 验证

```bash
node --check apps/companion/runtime-worker-registry.mjs
node --check apps/companion/sandbox-agent-recipes.mjs
pnpm vitest run \
  apps/companion/tests/runtime-worker-build.spec.ts \
  apps/companion/tests/sandbox-agent-image-build.spec.ts \
  apps/companion/tests/sandbox-agent-recipes.spec.ts
```

结果：全部通过（详见实现提交）。

Docker 行为验证：

- 在 `she-codex-acp-worker:0.1.0` 等价安全参数下，默认 `agent` 模式 `exec_command` 失败；
- 传入 `INITIAL_AGENT_MODE=agent-full-access` 后同一命令成功。

## 5. 发布与回滚

- 需要重新构建 `she-codex-acp-worker:0.1.0`，并重建已有 Codex sandbox 才能拿到新的
  Dockerfile ENV 与 launcher。
- 旧 Codex sandbox 不会自动获得新环境变量；模型配置刷新不会重建容器。
- 回滚：将 `INITIAL_AGENT_MODE` 恢复为 `agent` 或移除该默认值；但 rootless/cap-drop
  容器内会重新出现 bwrap 报错。
- 已知限制：`INITIAL_AGENT_MODE` 只控制新会话初始模式；ACP 模式列表仍暴露
  `read-only` / `workspace-write`，人工或协议切回后仍会触发 bwrap 失败。若需彻底禁用，应在
  后续版本过滤 Codex ACP 的受限模式或提供 Landlock/外部 sandbox 适配。
