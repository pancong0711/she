# SHE dev release 0.8.18-dev.4 / core 0.4.15-dev.4

> Channel: `dev`（固定 GitHub Release tag：`dev`）
> Date: 2026-12-11
> Companion: `0.8.18-dev.4`
> Core: `0.4.15-dev.4`
> 主题：全项目审核、诊断去敏与发布卫生门禁

## 本版重点

### 1. 全项目代码审核

- 复查凭据边界、命令执行、CORS/本地控制面、UDS 权限、Team MCP、ACP 并发、发布与供应链；
- 未发现新的高危凭据泄漏、任意宿主机命令执行或跨租户越权路径；
- 完整记录：`docs/CODE-AUDIT-2026-12-11-FULL-PROJECT.md`。

### 2. 诊断去敏

- 新增共享 `redactSensitiveText`；
- 对 Bearer、token、password、secret、URL userinfo 和已知 Session token 做 fail-safe 脱敏；
- dsh ACP、Qwen ACP、Qwen HTTP backend 的进程 `stderr` 与错误消息在进入诊断前统一脱敏；
- 避免 sidecar 子进程日志可能回显 session-scoped MCP token。

### 3. 发布卫生门禁

- 新增 `scripts/check-release-hygiene.mjs`；
- 扫描 tracked source、解包后的 core/companion bundle 与 dev manifests；
- 检测：
  - GitHub/AWS/Slack/OpenAI 风格 token；
  - 私钥块；
  - URL userinfo；
  - 开发者绝对路径；
- CI 增加 `pnpm security:check`；
- `scripts/build-dev-release.sh` 在打包后、上传前 fail closed。

### 4. 文档与许可证去敏

- 清理 `docs/MODEL-CREDENTIAL-PROXY.md` 中示例 provider key；
- 清理开发者本地绝对路径；
- 重新生成 `THIRD_PARTY_NOTICES.md`：
  - 11 direct；
  - 84 transitive；
  - 9 sandbox components。

## 验证

```text
tsc -b                              ✓
vitest run                          ✓ 163 files / 798 tests
apps/pwa vue-tsc                    ✓
release hygiene scan                ✓ 1090 files
third-party notices check           ✓
git diff --check                    ✓
core bundle smoke                   ✓
companion bundle verify             ✓
runtime asset build/check           ✓
```

Qwen ACP 真实 Docker E2E 保持通过：

```text
session create/resume               ✓
Team MCP bridge                     ✓
cancel isolation                    ✓
sidecar restart resume              ✓
two concurrent ACP sessions         ✓
```

## 升级说明

- Companion/Core 可直接通过 dev 通道更新；
- 本版不改变 Gateway、control-plane API 或 Agent runtime 协议；
- Qwen/dsh worker 镜像需要重新构建后才会包含新的诊断脱敏 sidecar；
- 旧 sandbox 不会自动更新 sidecar。

## 产物

```text
she-core-0.4.15-dev.4.tar.gz
she-companion-0.8.18-dev.4.tar.gz
she-launcher.mjs
core/core-release-manifest.json
companion/companion-release-manifest.json
```

## 校验值

```text
sha256 core:      c3706ea7303d95cf0b8b0f8d3739e4611a7b70c3acea83c1fcbcc9704eef4cb2  she-core-0.4.15-dev.4.tar.gz
sha256 companion: ce8ba315e42afa0299a032fa8925750168dcac79456eb186770acbcfa5abb6bd  she-companion-0.8.18-dev.4.tar.gz
sha256 launcher:  ce8f843be06cc54919ef03b1794254a29243203a83e8d89c50307da8e3b286ef  she-launcher.mjs
buildId:          20261211202021
source commit:    c9d47d62c8314a5e4188ec26e286e114e831b6fc
```
