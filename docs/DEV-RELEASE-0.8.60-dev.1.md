# SHE dev release 0.8.60-dev.1 / core 0.4.57-dev.1

> Channel: `dev`
> Companion: `0.8.60-dev.1`
> Core: `0.4.57-dev.1`
> 主题：Kimi Code Bash 审批归一化、ACP ToolCallUpdate 合并与 Codex/Qwen 权限识别修正
> 状态：已发布到 GitHub Release `dev`；Pages dev 通道、Release asset digest 与产物 SHA-256 已复核，CI / Platform Smoke / Pages workflow 均通过。

## 发布内容

### 1. Kimi Code Bash 审批修复

- ACP `session/request_permission` 的 `toolCall` 按规范作为 `ToolCallUpdate`，与此前 `session/update` 中的 tool call 状态合并；DSH、Kimi 及 Codex 关联 MCP 审批等只发送部分字段的 runtime 不再丢失 kind/rawInput/command。
- Kimi Code 仅在展示 `content` 中提供命令时恢复实际 shell command；普通未知命令归一化为 `ask` medium，危险命令继续 `deny` high/critical，无法恢复命令时仍 fail-closed 为 `permission.ask.shell-command-unavailable` high。
- 共享 ACP backend 按 `toolCallId` 缓存并合并 tool call 状态，缓存上限 256 条。

### 2. Codex 过度归一化修正

- MCP 识别改为显式 MCP 身份优先、command 存在判 shell、最后才做文本 MCP 匹配，避免命令标题包含 `mcp` 时误判为 `mcp-tool` 并绕过 shell 策略。
- 读取 Codex 请求级 `_meta.is_mcp_tool_approval`，并支持关联 MCP 审批从历史 tool call 的 `rawInput.server/tool` 恢复可信身份。
- `DENIED_TOOLS` 仅对非 shell action 生效，避免 Codex shell 的 `toolName` 为命令文本时被误判为禁止工具。

### 3. Qwen 与通用权限归一化

- Qwen 权限归一化不再信任模型可控的 `rawInput.name` 作为工具身份；同步修正 MCP/shell 判定顺序、请求级 `_meta` 与 `content` 命令回退。
- 保持 `ApprovalGrant.maxRisk` 仅支持 `low | medium`；high/critical 与危险命令继续 fail-closed。

## 验证

```text
pnpm typecheck                           ✓
pnpm test                                ✓ 222 个测试文件 / 1246 个测试
pnpm notices:check                       ✓
pnpm security:check                      ✓ 1330 files scanned
pnpm release:check-versions              ✓ companion=0.8.60-dev.1 core=0.4.57-dev.1
bash scripts/build-dev-release.sh artifacts/dev  ✓
core bundle smoke                        ✓ 0.4.57-dev.1 (control=ok, broker=ok)
verify-companion-bundle                  ✓ 0.8.60-dev.1
release hygiene (tracked + generated)    ✓ 1462 files scanned
```

## 产物校验值

```text
sha256 core:      da678291d611c513c8b863cbbdcd0a4ae1c93ec50e404eea6509991cd8c152fc
bytes core:       458736

sha256 companion: bd3e00e3cd1fe69daf686f7dc429f2f767260de3ba5a4c461de8b57be793620d
bytes companion:  1863723

sha256 launcher:  7c78a00e94d97ec54be1453d1ba712367e41ba43655b2bd00e9884faf9d51997
bytes launcher:   37987

sha256 companion manifest: 803360192da971bb471f68e909e1e735e7c512a5c75d08d962c8e5035e7ccf29
sha256 core manifest:      dec6abfa2e7b0ae2f9a1b38f858300fb6ef913c1a8bc20ad89d0d53d595aac74
sha256 runtime images:     4b81f84cec6409e4125c3c2663210a640b8b8059736f6ebd8be210e1f0fd38e1

sha256 install-companion.sh:   0203bd27530c172c8628e839c872a8c9839cb94205f8d6a1f0c494eb445fe112
sha256 install-companion.ps1:  e9aa6551aa948acad078640e03bc13f6ce015f1ea9426b0762fc93ee149a7b75

buildId:           20261222231605
source commit:     0247056622b622c008c25083d3e69a2fed8c2c1e
```

## 安装与更新

Dev manifests：

```text
https://github.com/pancong0711/she/releases/download/dev/core-release-manifest.json
https://github.com/pancong0711/she/releases/download/dev/companion-release-manifest.json
```

Pages dev channel：

```text
https://pancong0711.github.io/she/dev/core-release-manifest.json
https://pancong0711.github.io/she/dev/companion-release-manifest.json
```

Release URL：

```text
https://github.com/pancong0711/she/releases/tag/dev
```

## 发布状态

- 本地构建与校验完成：core/companion bundle smoke、companion bundle verify、PWA build、`pnpm typecheck`、`pnpm test`（222 files / 1246 tests）、notices、security 与 release hygiene（1462 files）通过；
- GitHub fixed Release `dev` 已更新为 `SHE dev 0.8.60-dev.1`（prerelease），上传 core/companion bundle、launcher、dev manifests、`runtime-image-manifest.json`、installers、`DEV-RELEASE-0.8.60-dev.1.md` 与 `DEV-RELEASE.md`；Release asset digest 与本地 staging 一致；
- Pages dev 在线复核通过：`/dev/core-release-manifest.json` 与 `/dev/companion-release-manifest.json` 返回 `0.4.57-dev.1` / `0.8.60-dev.1`（buildId `20261222231605`，source commit `0247056`），在线 core/companion bundle 与 launcher SHA-256 及 bytes 均与下方校验值一致；
- GitHub Release fallback URL 已复核 core/companion manifest 与 bundle 的 SHA-256/bytes；
- GitHub Actions（发布提交 `d8e2281`）：CI run `51093744577` success、Pages run `51093744658` success、Platform Smoke run `51093744558` success（Windows 直接通过；macOS 首次 runner 排队取消后重跑通过）；
- 本次发布已完成去敏检查：tracked + generated release hygiene（1462 files）通过；提交 diff、发布说明与 bundle 解压文本未发现真实凭据、租户 ID、附件 ID 或开发者本地路径。

## 兼容性

- 不修改 SQLite schema、gateway.v1 既有必填字段、ApprovalGrant 风险上限或既有审批 wire schema。
- ACP 权限事件仍输出既有 `permission-request` 结构；`inferGenericAcpPermissionAction` 新增可选请求级 `_meta` 参数，Qwen raw tool call 新增可选 `content` 字段，均为向后兼容增量。
- 本版同时更新 companion `0.8.60-dev.1` 与 core `0.4.57-dev.1`。
