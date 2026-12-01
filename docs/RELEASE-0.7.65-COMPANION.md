# SHE companion 0.7.65（SHE App Shell）发布说明

> Release：`v0.7.65-companion.1`
> Core：`0.3.45`
> 日期：2026-12-01

## Agent 镜像构建修复

修复了“构建成功但验证 `opencode` 不存在”的根因：

- 旧验证命令使用 `sh -lc 'command -v opencode'`；
- 官方 Debian/Node 镜像的 `/etc/profile` 会在 login shell 中重置 PATH；
- `/home/agent/.local/bin` 被移除，导致镜像里实际有 binary 仍报失败；
- 新验证显式导出 `/home/agent/.local/bin`，并用可写 `HOME=/tmp` 真正执行 `opencode --version`。

同时：

- npm 11+ lifecycle script 改为受控 `--allow-scripts=<reviewed-package>`，并做 feature detection；
- Dockerfile/安装脚本/验证命令抽到 `apps/companion/sandbox-agent-image-build.mjs`；
- 构建成功后输出 image ID 和 `she.agent.*` 非 secret labels；
- PWA 镜像校验失败时自动无缓存重建并复检一次；
- PWA 显示每个 recipe 的 model-proxy 支持方式、镜像构建联网需求和限制。

## Agent matrix

real-Docker 构建 + binary smoke 已验证：

```text
opencode 2.4.2
dsh      0.2.2-rc.5
pi       0.73.1
kimi     2.8.1
qwen     0.29.1
zcode    0.98.0（仅 ACP bridge）
```

Hermes 需要 npm postinstall 从 GitHub Releases 下载 uv、clone 上游 checkout 并 `uv sync`；在受限 GitHub 网络下应使用 egress sandbox + 转换为 model-proxy，或提供完整预构建自定义镜像。详见 `docs/AGENT-IMAGE-BUILD.md`。

## 发布状态

```text
release: https://github.com/pancong0711/she/releases/tag/v0.7.65-companion.1
code:    01e69b6
CI:      success
Pages:   success / online manifest + bundle SHA verified
```

## 发布产物

```text
file:   she-companion-0.7.65.tar.gz
bytes:  797099
sha256: 6e6f33fef0add544ff995eba437efbc76306e9bfc113584204053085a195fff2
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
Vitest                                      ✓ 66 files / 306 tests
build:companion + bundle verify             ✓
build:core                                  ✓
real Docker agent-image matrix              ✓ opencode/dsh/pi/kimi/qwen/zcode
real Docker model-proxy + conversion E2E     ✓
```
