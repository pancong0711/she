# SHE companion 0.7.63（SHE App Shell）发布说明

> Release：`v0.7.63-companion.1`
> Core：`0.3.43`（无变更）
> 日期：2026-12-01

## Agent 镜像构建后验证

`agent-image-build` job 现在在 Docker build 成功后额外执行：

```text
docker run --rm --pull=never --network none --read-only --cap-drop ALL
  --security-opt no-new-privileges --entrypoint sh <image>
  -lc 'command -v <agent-binary>'
```

- 验证失败时整个 job 标记 failed；
- 成功时输出 image ID；
- PWA 不会把“build 成功但 binary 不在镜像里”的镜像当作可创建镜像。

## 手动镜像检查

Sandboxes 创建表单新增：

```text
检查当前镜像的 Agent
```

可直接对当前镜像执行 broker `agent-check`，显示 binary 是否存在。

## 关于 `she-agent-opencode:2.4.2`

这是 companion `agent-image-build` 在**本机 Docker daemon** 中构建的本地镜像，不是 Docker Hub 公共镜像。它应当包含：

```text
/home/agent/.agents/opencode/2.4.2/
/home/agent/.local/bin/opencode
```

如果该 tag 仍然缺少 binary，请重新执行构建（不要手动 `docker tag`），并查看构建/验证日志。

## 发布产物

```text
file:   she-companion-0.7.63.tar.gz
bytes:  792822
sha256: 0879f72e751599858c87a68cbf31647d43e1ec68bfe4e35c76ab58f92a49e26d
```

## Verification

```text
tsc -b                                      ✓
vue-tsc --noEmit                            ✓
Vitest                                      ✓ 65 files / 297 tests
build:companion + bundle verify             ✓
real Docker agent-image-build smoke         ✓
```
