# 代码安全审核与整改记录（2026-12-25）

> 审核基线：`main @ ee49672c`（0.8.66-dev.1 / core 0.4.63-dev.1）
> 范围：broker 宿主机挂载边界、control-plane 附件存储、事件流资源上限、model-proxy 上游解析与发布前安全边界
> 安全策略入口：[`SECURITY.md`](../SECURITY.md)（仓库根目录，不是 `docs/SECURITY.md`）

## 1. 结论摘要

本次确认并修复 1 个 P1、2 个 P2，以及 1 个此前仅列为研究项的 DNS 重绑定/TOCTOU 风险；未发现新的 P0。

| 编号 | 问题 | 级别 | 状态 | 主要位置 |
| --- | --- | --- | --- | --- |
| KIMI-01 | 宿主机挂载保护未拒绝受保护目录祖先 | P1 | 已修复 | `apps/broker/src/host-mounts.ts`、`apps/companion/local-agents.mjs` |
| KIMI-02 | 附件缺少累计配额与 TTL/回收生命周期 | P2 | 已修复 | `apps/control-plane/src/attachment-store.ts`、`config.ts`、`main.ts` |
| KIMI-03 | 事件流去重集合与投递链无显式上限、无背压 | P2 | 已修复 | `apps/control-plane/src/server.ts` |
| KIMI-R1 | model-proxy 签发时 DNS 校验与请求时解析之间存在重绑定/TOCTOU 面 | 已升级为修复项 | 已修复 | `packages/model-proxy/src/index.ts` |
| KIMI-04 | 安全文档/ADR 状态与实现漂移、ADR-0003 重号、易失真行数 | 文档 | 已修复 | `SECURITY.md`、`docs/ADR-*`、`docs/ARCHITECTURE.md` |

## 2. 修复细节

### 2.1 KIMI-01：宿主机挂载祖先逃逸

`assertUsableHostSource()` 原先只检查 source 等于受保护路径或位于其内部，未检查 source 是受保护路径的祖先。
因此挂载 `~/.config` 会把 `.config/she`、`.config/gcloud`、`.config/gh`、`.config/opencode` 一并暴露。

修复：

- 对 `FORBIDDEN_SYSTEM_PATHS` 与 `FORBIDDEN_HOME_RELATIVE_PATHS` 同时执行双向检查：相等、后代、祖先全部拒绝；
- `workspace` / `legacy` / `home` 三类 target 共用同一校验入口，且均在 `realpath` 后执行，覆盖符号链接别名；
- Companion `local-agents.mjs` 使用与 broker 一致的预检，在生成迁移计划前阻断受保护祖先/凭据目录，并增加“只读挂载暴露所选目录全部内容”的 UI/计划提示；
- 文件名相似路径（如 `~/.config2`）及不含受保护子目录的正常叶子配置目录仍允许。

### 2.2 KIMI-02：附件配额、TTL 与孤儿清理

`AttachmentStore` 增加：

- 单请求大小上限（沿用 `SHE_ATTACHMENT_MAX_BYTES`，默认 10 MiB）；
- 全局字节/文件配额（`SHE_ATTACHMENT_MAX_TOTAL_BYTES` 默认 1 GiB、`SHE_ATTACHMENT_MAX_FILES` 默认 10,000）；
- per-connector 字节/文件配额（默认 512 MiB / 5,000）；owner 上传只计全局配额；
- 写入前在 per-store 异步锁内检查并预留，写入失败回滚 `.bin`，不留下半写文件；
- 未引用上传 TTL 默认 7 天；仍被 durable Task 引用的附件在清理时保留并刷新过期时间；
- 周期 sweep 幂等清理过期未引用文件、缺失配对元数据、损坏 metadata、`.tmp-*` 与崩溃遗留孤儿 `.bin`；
- `GET /v1/admin/attachments` 暴露 usage、限额、TTL 与上次清理结果；
- 不可恢复错误在 HTTP/任务提交路径返回明确 413/失败语义，不静默写盘。

### 2.3 KIMI-03：事件流有界化与背压

`/v1/events` 每连接不再维护无界 `sentSequences` 或无限 `deliveryTail` 链：

- 去重改为“单调高水位 + 有界乱序窗口”（默认 4096），且仅在 scope 过滤与动态授权通过后占用；
- replay 期间 live 事件进入有界 pending 缓冲；replay 完成后按 sequence 排序进入有界队列；
- live 队列与 pending 同时受条目数（默认 1024）与估算字节数（默认 4 MiB）限制；
- `response.write()` 返回 `false` 时等待 `drain`；超时（默认 15s）断开连接并计数；
- 慢消费者被主动断开，不阻塞共享 poller 或其他健康连接；心跳在背压时不会被无界堆积；
- `GET /v1/admin/event-streams` 暴露活动连接、队列深度/字节、pending、dedup 窗口、慢消费者断开与写超时计数。

### 2.4 KIMI-R1：model-proxy 连接级 DNS 校验与地址 pinning

原实现在 capability 签发/重绑时解析并校验 DNS，但 `fetch()` 会再次解析，理论上存在 DNS 重绑定 TOCTOU。
现改为使用 Node `http`/`https` 客户端并在每次连接时提供受校验的 `lookup`：

- 每次连接先重新执行 host allowlist 与私有/loopback/metadata 地址策略；
- 解析结果只要包含私有/loopback 地址即 fail closed；
- socket 直接连接经校验的地址，同时保留原 URL 的 Host 与 TLS SNI/证书校验；
- 上游 3xx 响应直接按失败处理，不跟随重定向；
- HTTP 响应 hop-by-hop/`set-cookie`/`content-length` 等危险头继续过滤。

### 2.5 文档对齐与 ADR 编号

- `SECURITY.md` 更新支持版本、模型凭据现状、挂载边界、附件配额/TTL、事件流上限与 DNS pinning；
- `ADR-0006`、`ADR-0008` 更新为已实现/待验收的真实状态；
- 原 `ADR-0003-supervised-companion-update.md` 重编为 `ADR-0009-supervised-companion-update.md`，旧路径保留兼容重定向，并新增 `docs/ADR-INDEX.md`；
- `docs/ARCHITECTURE.md` 移除易失真的 `server.ts` 精确行数描述。

## 3. 回归测试

新增/更新测试覆盖：

- broker：受保护路径直接命中、后代、祖先、符号链接别名、`workspace`/`legacy`/`home` target、系统路径祖先、相似名称与非敏感叶子目录；
- companion：受保护凭据祖先/直接路径/符号链接在迁移计划阶段阻断，受保护 workspace 祖先阻断；
- attachment-store：全局与 per-connector 配额、并发上传不超卖、失败无残留、TTL 引用保留/刷新/解除后清理、孤儿与损坏文件清理、重启后元数据恢复；
- event-stream：有界去重窗口、owner admin 指标、paused slow consumer 断开且健康流不受影响、写超时触发、原有 replay/live/scope/auth 行为；
- model-proxy：连接时私有地址解析拒绝、受校验 IP 连接并保留 Host 头、既有 header/path/model/quota/SSE 测试；
- config：附件配额/TTL 默认值与环境变量覆盖。

## 4. 残余风险与后续项

- 文件凭据后端仍非 OS keychain；Windows/macOS Docker Desktop 真机验收仍待完成；
- 附件清理依赖控制面周期 sweep；若进程长期不运行，磁盘占用由既有配额硬上限约束，但不会自动回收；
- 事件流指标为进程内聚合，进程重启后归零；
- model-proxy 的上游证书校验依赖 Node TLS 默认信任库；自定义私有 CA 场景仍需按部署策略配置；
- 本次不修改 gateway/companion/broker wire 契约或 SQLite schema。
