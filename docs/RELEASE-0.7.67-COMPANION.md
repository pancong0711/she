# SHE companion 0.7.67（SHE App Shell）发布说明

> Release：`v0.7.67-companion.1`
> Core：`0.3.46`
> 日期：2026-12-01

## 修复预构建 Agent 被持久 home 挂载覆盖

用户 sandbox 日志：

```text
Error: Cannot find module '/opencode'
```

根因不是 OpenCode 安装失败，而是镜像布局错误：

- 旧 builder 将 Agent 安装到镜像内 `/home/agent/.local` 和 `/home/agent/.agents`；
- broker 创建 sandbox 时把持久 home bind mount 到 `/home/agent`；
- 该挂载覆盖了镜像内 Agent binary；
- Node 基础镜像的 `docker-entrypoint.sh` 找不到 `opencode`，回退为 `node opencode`，产生 `Cannot find module '/opencode'`。

新 builder 改为：

```text
/opt/she/agents/<agent-id>/<version>
/usr/local/bin/<binary> -> /opt/she/agents/<agent-id>/<version>/bin/<binary>
```

`/opt` 与 `/usr/local/bin` 不在持久 home 挂载范围内，因此镜像内 binary 在 sandbox 中可见。

## 验证增强

- Agent image smoke 测试使用空 tmpfs 覆盖 `/home/agent`，模拟真实 sandbox；
- broker `agent-check` 同样挂载空 `/home/agent`，旧 home-only 镜像会被正确拒绝；
- real-Docker 验证新镜像在空 home 挂载下可正常运行 `opencode serve`；
- 构建 labels 增加 `she.agent.install-prefix` 与 `she.agent.command`。

## 已有 sandbox 恢复

重建 image tag 不会更新已存在容器的 rootfs。请：

1. 重建 `she-agent-opencode:<version>`；
2. 对 stopped sandbox 使用“删除并按保留数据”；
3. 用相同名称与镜像创建新 sandbox，复用原 home/cache/workspace；
4. 新 sandbox 会重新签发 capability。

详见 `docs/AGENT-IMAGE-BUILD.md`。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.67-companion.1
code:    820e302
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-companion-0.7.67.tar.gz
bytes:  801020
sha256: 001cf8858eeaa9a7274d3386f6b4057d30d38b2d94751c78cab20224e6f73e56
```

```text
file:   she-launcher.mjs
bytes:  32660
sha256: 16fd7b8f5f90dff4652b6a7349c8c5b95e6e6ee85b0c6db49da63f7cf79e0bd9
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 67 files / 309 tests
build:companion + bundle verify             ✓
real Docker agent image + empty-home smoke  ✓
real rootless Docker model-proxy E2E        ✓
```
