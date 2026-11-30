# SHE 文件保存、清理与卸载

> 日期：2026-11-27
> 状态：当前实现说明

## 1. 结论

新安装的 SHE 使用单一 `SHE_HOME` 作为 App 根目录。

默认安装位置：

1. 如果 launcher 所在目录已经有 `app/launcher.mjs`，继续使用该目录；
2. 否则如果已经存在旧 XDG 安装，继续升级旧安装；
3. 否则**安装到 start.sh / start.bat 所在目录**。

因此最推荐的做法是先把启动脚本放进一个专用目录，例如：

```text
~/Applications/SHE/
  start.sh
  start.bat
  start.command
```

然后运行该目录里的启动脚本。Windows 直接双击同目录的 `start.bat`。

也可以显式覆盖：

```sh
SHE_HOME="$HOME/Applications/SHE" bash start.sh
```

Windows PowerShell：

```powershell
$env:SHE_HOME="$env:USERPROFILE\Applications\SHE"
.\start.ps1
```

PWA 安装完成后可以在 Settings → SHE_HOME 中填写新的绝对路径，点击“更改
SHE_HOME 并自动迁移”。迁移流程会：

- 停止 Core；
- 复制 app/core/config/state/workspaces/sandboxes 等持久数据；
- 跳过 `run/` 和 staging 下载缓存；
- 写一个跨启动的 home pointer；
- 请求 Companion 重启。

旧目录不会自动删除，确认新目录正常后再手动删除。

安装后 `SHE_HOME/bin/she` 和 `she-companion` 会记录同一个 `SHE_HOME`，日常启动
使用：

```sh
"$SHE_HOME/bin/she"
```

## 2. 下载文件和保存位置

### 2.1 start.sh / start.ps1 bootstrap

| 文件 | 位置 | 清理 |
|---|---|---|
| companion manifest | 系统临时目录 | 脚本退出时 `trap` 删除 |
| launcher 临时文件 | 系统临时目录 | 校验后复制到 App 根目录，临时目录删除 |
| launcher | `SHE_HOME/app/launcher.mjs` | 稳定保留，仅显式刷新时替换 |

### 2.2 Companion / App Shell 更新

| 文件 | 位置 | 清理 |
|---|---|---|
| companion bundle 下载 | `SHE_HOME/app/staging/` | 成功/失败安装结束后自动删除 |
| bundle 解压临时目录 | `SHE_HOME/app/staging/extract-*` | 安装结束自动删除 |
| 当前 App | `SHE_HOME/app/versions/<version>/` | 保留 current |
| 上一版 App | `SHE_HOME/app/versions/<old-version>/` | 保留用于回滚 |
| 更旧版本 | `SHE_HOME/app/versions/` | 自动删除，仅保留当前 + 上一版本 |
| current 指针 | `SHE_HOME/app/current` | 持久 |
| 最近一次更新结果 | `SHE_HOME/app/last-update.json` | 只保留一个文件 |
| update-pending | `SHE_HOME/app/update-pending.json` | supervisor 确认后删除 |

### 2.3 Core 更新

| 文件 | 位置 | 清理 |
|---|---|---|
| core bundle 下载 | `SHE_HOME/core/staging/` | 更新结束自动清空 |
| core 解压临时目录 | 系统临时目录 | `install-core-bundle.sh` 退出时删除 |
| 当前 Core | `SHE_HOME/core/versions/<version>/` | 保留 current |
| 上一版 Core | `SHE_HOME/core/versions/<old-version>/` | 保留用于回滚 |
| 更旧 Core | `SHE_HOME/core/versions/` | 自动删除，仅保留当前 + 上一版本 |
| pending/state | `SHE_HOME/core/pending.json` / `state.json` | pending 成功后删除 |

### 2.4 运行时数据

```text
SHE_HOME/
  config/       # worker.json、workspaces.json、gateway.json、token 等
  state/        # SQLite、broker registry/audit、日志状态
  workspaces/   # 默认 workspace 和迁移工作区
  sandboxes/    # sandbox 持久数据目录
  migrations/   # Agent Migration 记录
  bin/          # she / she-companion 命令
  run/          # 无 XDG_RUNTIME_DIR 时的 socket
```

跨启动的 home pointer 位于：

```text
Linux/macOS: ${XDG_CONFIG_HOME:-~/.config}/she/home.json
Windows:     %APPDATA%\SHE\home.json
```

这是为了让已安装的 launcher 在重启后能找到迁移后的新 `SHE_HOME`。删除
`SHE_HOME` 时也建议删除这个 pointer。

有 `XDG_RUNTIME_DIR` 时，socket 仍使用：

```text
$XDG_RUNTIME_DIR/she/control.sock
$XDG_RUNTIME_DIR/she/broker.sock
```

这是系统运行时临时目录，App 停止后 socket 由进程关闭；它不是持久业务数据。

## 3. 自动清理策略

已实现：

- bootstrap 临时目录自动删除；
- App/Core staging 下载包在安装结束后删除；
- 解压临时目录在安装结束删除；
- 版本目录只保留 current 和上一版；
- update-pending 在 supervisor 确认后删除，只保留一个 `last-update.json`；
- `start.sh` 本地 launcher 优先，已安装后不再重复下载 launcher。

不会自动删除：

- 当前和上一版 App/Core；
- `config/state/workspaces/sandboxes/migrations` 业务数据；
- Docker 自己管理的镜像、容器和 Docker 数据根；
- 用户选择的项目 workspace；
- 系统级/用户级自启动配置（这些在 OS 配置目录中）。

## 4. 为什么默认仍是 XDG 而不是脚本旁边

`start.sh` 通常下载到 `~/Downloads`，如果把 App 安装到脚本旁边，用户清理
Downloads 会误删 App。因此默认放在用户级数据目录，同时允许 `SHE_HOME` 指定
任意目录。

推荐的自定义安装方式：

```sh
SHE_HOME="$HOME/Applications/SHE" bash start.sh
```

不要把 `SHE_HOME` 指向：

- 文件系统根目录；
- 用户 home 本身；
- 临时目录（`/tmp`）；
- 云同步目录中正在同步的 node_modules 或数据库目录（可作为实验，但不建议生产）。

## 5. 卸载步骤

由于 App、Core、配置、状态和 sandbox 数据仍可能涉及 Docker 与 OS 自启动配置，
“删除一个文件夹”可以清掉 SHE 自己管理的持久数据，但建议按以下顺序操作：

1. PWA Settings 中关闭“登录自启动”；
2. PWA Settings 中停止 Companion；
3. 删除自启动文件（如已启用）：
   - Linux：`~/.config/systemd/user/she-companion.service` 或
     `~/.config/autostart/she-companion.desktop`
   - macOS：`~/Library/LaunchAgents/dev.she.companion.plist`
   - Windows：Startup 文件夹中的 `she-companion.cmd`
4. 删除 App 根目录：
   ```sh
   rm -rf "$SHE_HOME"
   ```
5. 可选清理 Docker sandbox 容器和镜像：
   ```sh
   docker ps -a --filter label=she.sandbox --format '{{.Names}}' | xargs -r docker rm -f
   docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E '^(she-sandbox|she-local-ubuntu)' | xargs -r docker image rm
   ```
6. 删除 home pointer（否则下次启动脚本仍会指向已删除目录）：
   ```text
   ${XDG_CONFIG_HOME:-~/.config}/she/home.json
   %APPDATA%\SHE\home.json
   ```
7. 如果使用过旧布局，确认并删除旧目录：
   ```text
   ${XDG_DATA_HOME:-~/.local/share}/she/companion
   ~/.config/she
   ~/.local/state/she
   ~/.local/bin/she
   ~/.local/bin/she-companion
   ```

删除 `SHE_HOME` 之前必须停止运行中的 Companion/Core，否则正在写入的 SQLite
或版本目录会造成未定义状态。

## 6. 卸载后残留检查

可检查：

```sh
command -v she
command -v she-companion
systemctl --user status she-companion.service
docker ps -a --filter label=she.sandbox
```

如果仍有旧版本文件，优先重新运行启动脚本并执行一次迁移/更新，让接管逻辑完成
清理后再删除整个目录。
