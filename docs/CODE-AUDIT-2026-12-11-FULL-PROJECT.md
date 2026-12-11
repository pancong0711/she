# 全项目代码审核与去敏记录（2026-12-11）

> 范围：`apps/`、`packages/`、`scripts/`、`.github/workflows/`、`docs/` 与 dev 发布产物。
> 目标：在发布新 dev 前检查凭据边界、命令执行、诊断泄露、发布去敏、许可证清单和门禁一致性。

## 1. 结论

- 未发现新的高危凭据泄漏、任意宿主机命令执行或跨租户越权路径。
- 修复了 2 个发布/诊断层问题：
  1. Runtime ACP 进程 `stderr` 可能原样进入诊断错误，已加入共享脱敏并在 dsh / Qwen ACP / Qwen HTTP backend 的 exit detail、错误消息中应用；
  2. 文档与代码扫描发现示例 provider key、开发者绝对路径和过期第三方 notices，已去敏并新增发布门禁。
- 新增 `scripts/check-release-hygiene.mjs`，在 CI 和 dev release 构建中 fail closed。

## 2. 审核项与结果

### 2.1 凭据与 secret 边界

| 检查项 | 结果 |
|---|---|
| Git tracked 高置信 secret（GitHub/AWS/Slack/OpenAI 风格/私钥） | 无真实凭据 |
| URL userinfo / 文档示例 key | 已替换为 `[REDACTED_PROVIDER_KEY]` |
| 开发者绝对路径 | 已清理，并加入扫描规则 |
| credential store 文件权限 | `0700` 目录、`0600` 文件、临时文件 + rename |
| model-proxy capability | 只保存 token hash；审计不含 token/header/body |
| connector env | `0600`；状态接口只返回 configured 布尔值 |
| broker/control-plane UDS | socket `0600`，父目录 `0700` |
| sandbox model-proxy key | 宿主侧注入；sandbox 仅占位符 |

### 2.2 命令执行与输入边界

| 位置 | 结论 |
|---|---|
| Companion 作业/安装器 | 使用 `spawn(command, args)`，无 `shell: true`；Docker tag/base image/profile/package spec 均有白名单或格式校验 |
| Broker Docker exec | 参数数组直接传 `docker exec`，没有 shell 拼接；审计只记录 argv0/argvCount/cwd |
| Agent image build | recipe/version/tag/base image 经过校验；上下文目录临时创建并清理 |
| Qwen/dsh ACP spawn | 固定 binary/args；MCP URL 和 Session token 为 sidecar 内部生成 |
| Local agent migration | 只读扫描、显式策略、回滚；命令展示前脱敏 |

### 2.3 认证、CORS 与本地控制面

- Companion 只绑定 `127.0.0.1`；
- 浏览器 origin 使用显式 allowlist（GitHub Pages + loopback dev）；
- 所有会改变本地状态的 Companion API 都要求 `x-she-local-action: 1`；
- Companion 代理会覆盖浏览器传入的 Authorization 为本地 0600 token；
- PWA 不接收 provider secret；
- connector secret 值不进入 SHE status、PWA 或 agent prompt。

### 2.4 Team MCP / ACP 并发

- dsh / Qwen ACP 均为每个 Session 独立随机 token；
- Team MCP 调用按 token → Session → active prompt 路由；
- 非法/未绑定 token fail closed；
- 同一 Session 单 active prompt；跨 Session 并发槽可配置；
- resume 轮换 token，dispose/close/进程退出撤销 token；
- 进程 stderr 和错误消息在进入诊断前脱敏。

### 2.5 发布与供应链

- `THIRD_PARTY_NOTICES.md` 原先过期，已重新生成（11 direct / 84 transitive / 9 sandbox components）；
- 新增发布前扫描：
  - GitHub token、AWS key、Slack token、OpenAI/Anthropic 风格 key、私钥块、URL userinfo；
  - 开发者 checkout 路径与 Windows 用户目录；
  - tracked source + 解包后的 core/companion bundle + dev manifests。
- CI 增加 `pnpm security:check`；
- `scripts/build-dev-release.sh` 在上传前执行同一扫描。

## 3. 修复清单

```text
packages/agent-runtime/src/redaction.ts             新增共享诊断脱敏
packages/agent-runtime/tests/redaction.spec.ts      新增脱敏回归测试
packages/agent-runtime/src/index.ts                 导出脱敏工具
packages/adapters/agent-dsh/src/backend.ts          stderr/错误消息脱敏
packages/adapters/agent-qwen-code/src/acp-backend.ts stderr/错误消息脱敏
packages/adapters/agent-qwen-code/src/backend.ts    HTTP backend 诊断脱敏
scripts/check-release-hygiene.mjs                   新增发布 secret/路径扫描
scripts/build-dev-release.sh                        发布前 fail-closed 扫描
.github/workflows/ci.yml                            CI 发布卫生门禁
package.json                                        新增 security:check
docs/MODEL-CREDENTIAL-PROXY.md                      示例 provider key 去敏
docs/20261210-实现-消息任务线第一阶段.md            开发者绝对路径去敏
THIRD_PARTY_NOTICES.md                              重新生成
```

## 4. 门禁结果

```text
tsc -b                              ✓
vitest run                          ✓ 163 files / 798 tests
apps/pwa vue-tsc                    ✓
release hygiene scan                ✓ 1013 files
third-party notices check           ✓
git diff --check                    ✓
runtime asset build/check           ✓
```

真实 Docker E2E 仍沿用本版 Qwen ACP 验证结果：

```text
Qwen ACP session create/resume      ✓
Team MCP bridge                     ✓
cancel isolation                    ✓
sidecar restart resume              ✓
two concurrent ACP sessions         ✓
```

## 5. 剩余风险

1. Approval permission payload 中的 `action.command/path` 仍可能包含敏感命令参数，用于 Grant 路径/网络授权判断；当前通过 UI 脱敏与本地存储权限控制，尚未做字段级加密。
2. Companion CORS 明确允许受控的 GitHub Pages origin；这是 PWA 与本地 Companion 的既定连接模型，但若 Pages 仓库被攻陷，攻击面会集中到本地 Companion 的 allowlist API。
3. Qwen ACP `listModels()` 在没有现有 Session 时会保留一个辅助 Session，直到进程关闭；当前不构成敏感数据问题，但高频 diagnostics 仍需观察资源。
4. 依赖漏洞实时数据库审计依赖网络；本次以 lockfile、notices 和现有测试门禁为准，未替代独立 SCA 服务。
5. 删除已入库的真实 secret 时仍需轮换并清理 git 历史；本次扫描未发现需要轮换的真实凭据。
