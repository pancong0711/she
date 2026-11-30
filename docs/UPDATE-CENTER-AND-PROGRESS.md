# 更新中心与下载进度设计

> 日期：2026-11-30
> 状态：已实现首版

## 1. 更新入口统一

更新操作集中在：

```text
Install & Doctor → 版本与更新（Update Center）
```

以前分散在 Settings、Install & Doctor、Packages 的“检查更新/安装更新”入口现在收敛为：
**版本检查、安装、重启和回滚操作只在 Update Center 出现。**

Settings 保留：

- companion URL / 连接状态；
- companion 重启、停止；
- worker / OpenCode 配置；
- sandbox 默认配置；
- SHE_HOME 查看与迁移；
- autostart。

Packages 保留：

- 组件清单、版本、安装状态；
- 指向 Update Center 的导航按钮；
- launcher / start 脚本下载（仅首次安装或恢复）。

Help 只做说明，不提供更新动作。

## 2. 各层更新位置与职责

| 层 | 位置 | 更新方式 | 说明 |
|---|---|---|---|
| PWA 静态页面 | 浏览器/SW 缓存 | 强制刷新 / 新 app bundle | 页面自身不能替换本机进程 |
| App Shell / companion | `SHE_HOME/app/versions/<version>` | Update Center → 检查/安装并重启 | 由 stable launcher/supervisor 切换 |
| Core | `SHE_HOME/core/versions/<version>` | Update Center → 检查/安装 Core | 停旧 core、切换、启动、health/rollback |
| Launcher | `SHE_HOME/app/launcher.mjs` | start.sh/start.ps1 首次安装或恢复 | 不随 App Shell 更新，由 start 脚本刷新 |
| start 脚本 | 用户下载的 start.* | 重新下载 / launcher 恢复 | 日常更新不需要重复下载 |
| 本地 fallback image | Docker local store | `pnpm sandbox:fallback-image` | 不经过 registry，不是 update center 组件 |

### Update Center 显示

- PWA build version；
- App Shell current / available；
- Core current / available；
- launcher 版本和是否 installed；
- 统一检查结果；
- 更新错误和 action 结果。

按钮：

```text
检查全部更新
检查 App Shell 更新
安装 App Shell X 并重启
检查 Core 更新
安装/更新 Core
强制刷新 PWA
下载 start.sh / start.command / start.bat
```

## 3. Sandbox 镜像拉取进度

Sandbox 创建前会先显式拉取镜像：

```text
PWA 选择镜像 → resolve image source
  → POST /broker/v1/images/pull (NDJSON)
  → docker image inspect
  → docker pull（流式 stderr/stdout）
  → PWA 显示状态、elapsed、最近日志
  → docker run --pull=never
  → 启动 Agent recipe（如选择）
```

### 超时策略

不再使用“总共 600 秒”硬截止：

- 只要 Docker 持续输出进度，就继续下载；
- 只有在连续 **120 秒没有任何输出** 时才判定为 stalled；
- 可通过：
  ```sh
  SHE_DOCKER_PULL_STALL_TIMEOUT_MS=300000
  ```
  覆盖；
- 拉取失败/被 kill 时，PWA 显示最后若干行 Docker 输出和完整错误。

### Agent 安装进度

如果创建时选择了 Agent recipe：

- 容器启动后 PWA 轮询验证命令；
- Sandbox 卡片显示：
  - installing；
  - verification attempt；
  - verified / failed；
  - 开始时间。
- 验证窗口按 recipe bootstrap timeout + 60 秒计算。

## 4. 当前限制

- 镜像拉取目前由 PWA 在创建前触发；CLI 的 `sandbox create` 还没有对应的显式 pull 命令；
- PWA 的拉取进度是文本行 + elapsed，不是精确百分比；
- Agent 安装进度是轮询验证状态，不是容器 stdout 实时流；
- Docker 自身不会报告统一总进度，层完成/下载行只能近似展示；
- 同一镜像并发拉取尚未做全局锁；
- 如用户关闭页面，broker 侧 pull 可能继续执行到完成。
