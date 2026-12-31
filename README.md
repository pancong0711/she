# she

`she` 是独立的 agent control plane 项目。

**在线 PWA**：<https://pancong0711.github.io/she/>（静态安装/引导页，可连接本机 SHE companion）

它的职责是管理 agent **怎么跑、在哪里跑、和谁协作、用什么凭据**，而不是实现某个聊天平台。飞书通道继续由 `feishu4dsh` 负责；`she` 通过版本化协议与其薄适配层协作。

## 本机 App 布局

新安装统一使用 `SHE_HOME`：

```text
Linux/macOS: ${XDG_DATA_HOME:-~/.local/share}/she
Windows:     %LOCALAPPDATA%\SHE

SHE_HOME/
  app/          # 可更新 App Shell（companion + bundled PWA）
  core/         # 高频更新的控制面/broker bundle
  config/       # 0600 配置与 token
  state/        # SQLite、broker registry/audit
  run/          # 无 XDG_RUNTIME_DIR 时的 socket 目录
  bin/          # she / she-companion 命令
  workspaces/   # 默认 workspace 与迁移目录
```

旧 `${SHE_HOME}/companion`、`~/.config/she`、`~/.local/state/she` 仍可运行。
可执行 `pnpm home:migrate` 查看计划，或：

```sh
node scripts/migrate-she-home.mjs --apply
```

迁移只复制、不删除旧目录；完成后重启 SHE。

## 首次安装与启动 launcher

SHE 的安装分为两层：

- **App Shell / companion**：稳定启动层，负责 PWA host、本地 API 代理、更新和进程监督；
- **Core**：高频更新的 control-plane + broker bundle，可以在 PWA 的 Install & Doctor / Update Center 中安装和更新。

terminal 只需要完成首次 App Shell 引导；Provider、模型、Workspace、Sandbox、Connector、Core 安装和日常更新都可以在 PWA 中完成。

### 前置条件

- 普通用户运行，不要使用 root；
- Node.js `^22.19.0 || >=24.0.0`；
- `curl`、`tar`；
- Docker/rootless Docker 可选，sandbox 功能需要。

`start.sh`、`start.ps1`、launcher 和 companion 都不会安装 Node/Docker，不会请求 sudo。

### 方式一：从 PWA 下载启动脚本

打开 <https://pancong0711.github.io/she/>，下载并运行：

```text
start.bat       # Windows
start.command   # macOS
start.sh        # macOS/Linux
```

启动脚本会：

1. 检查 Node.js、curl、tar；
2. 从 release manifest 下载 checksum-verified launcher；
3. 安装 companion 到 `SHE_HOME/app`；
4. 创建 `SHE_HOME/bin/she` 和 `SHE_HOME/bin/she-companion`；
5. 启动 companion；
6. 在桌面环境自动打开 `http://127.0.0.1:8787`。

首次运行后，日常更新在 PWA 的 **Install & Doctor → 版本与更新** 中完成，不需要重复下载启动脚本。

### 方式二：服务器或终端首次安装

不要依赖脚本所在目录作为安装位置，显式指定一个专用 `SHE_HOME`：

```sh
export SHE_HOME="$HOME/Applications/SHE"
mkdir -p "$SHE_HOME"
cd "$SHE_HOME"
curl -fsSLO https://pancong0711.github.io/she/start.sh
SHE_NO_BROWSER=1 bash start.sh
```

dev 通道仅用于测试：

```sh
SHE_HOME="$HOME/Applications/SHE" \
SHE_NO_BROWSER=1 \
SHE_UPDATE_CHANNEL=dev \
SHE_COMPANION_MANIFEST_URL=https://pancong0711.github.io/she/dev/companion-release-manifest.json \
SHE_CORE_MANIFEST_URL=https://pancong0711.github.io/she/dev/core-release-manifest.json \
bash start.sh
```

`start.sh` 是非交互脚本，不会询问 API Key、模型或 Docker 配置。`SHE_NO_BROWSER=1` 用于服务器/无桌面环境，避免调用 `xdg-open`。如果不显式设置 `SHE_HOME`，脚本会把应用安装在自己所在的目录，因此服务器部署建议始终显式指定。

安装完成后，launcher 和命令位于：

```text
$SHE_HOME/app/launcher.mjs
$SHE_HOME/bin/she
$SHE_HOME/bin/she-companion
```

首次启动 companion 后，浏览器打开：

```text
http://127.0.0.1:8787
```

在 Setup / Install & Doctor 页面点击“安装 Core”，然后完成 Provider、Model、Workspace 等配置。

服务器上建议用 `tmux`、`nohup` 或 systemd user service 保持进程：

```sh
tmux new -s she
SHE_HOME="$HOME/Applications/SHE" SHE_NO_BROWSER=1 bash start.sh
```

### 日常启动与更新

安装完成后不需要每次运行 `start.sh`，可以直接启动 launcher：

```sh
"$SHE_HOME/bin/she"
# 或
"$SHE_HOME/bin/she-companion"
```

也可以通过 PWA Settings 开启登录自启动，交给 systemd user service 或系统启动项管理。

`start.sh` 是幂等的：再次运行会优先使用已安装的 launcher，不会重复安装。PWA 内的 companion 自更新要求 companion 由 launcher/supervisor 启动；如果通过 `pnpm companion` 以开发模式直接运行，Core 和设置仍可管理，但 companion 自更新/重启按钮会受限。

### 服务器安装与局域网访问 PWA

目标：在局域网 Linux 服务器的专用普通用户 `she` 下安装 SHE，本地电脑通过 SSH 端口转发访问服务器上的 companion。浏览器地址仍然是 `http://127.0.0.1:8787`，属于安全上下文，因此 PWA 安装、Service Worker、Install & Doctor 以及后续 Provider/Model/Workspace/Connector 配置，都与本地安装时完全一致。

```text
本地浏览器 http://127.0.0.1:8787
  │  ssh -N -L 8787:127.0.0.1:8787 she@192.168.1.10
  ▼  局域网内加密转发
服务器 127.0.0.1:8787 SHE companion（只监听 loopback）
```

完整分步说明（含 Debian/Fedora/Arch、systemd 常驻与排查）见 [docs/SERVER-LAN-DEPLOYMENT.md](docs/SERVER-LAN-DEPLOYMENT.md)，rootless Docker 细节见 [docs/DOCKER-INSTALL.md](docs/DOCKER-INSTALL.md)。

约定：`admin` 是有 `sudo` 权限的管理员；`she` 是运行 SHE 和 rootless Docker 的专用普通用户。除标注 `sudo` 的命令外，其余命令都以 `she` 用户执行。

示例中的 `192.168.1.10`（服务器）和 `192.168.1.50`（网关机）请替换为实际局域网 IP。

#### 1. 创建专用 Linux 账户（管理员执行）

Ubuntu / Debian：

```sh
sudo adduser --disabled-password --gecos "SHE runtime" she
sudo passwd she
```

RHEL / Fedora / Rocky：

```sh
sudo useradd -m -s /bin/bash she
sudo passwd she
```

在本地局域网电脑写入登录公钥并验证：

```sh
ssh-copy-id she@192.168.1.10
ssh she@192.168.1.10
whoami
```

预期输出 `she`。不要给 `she` 通用 sudo 权限，也不要把 `she` 加入 root Docker 的 `docker` 组：

```sh
sudo -l -U she
```

#### 2. 安装基础工具与 Node.js

管理员安装基础工具（`xz-utils` 用于解压 Node 官方 `tar.xz` 包，`git` 用于方式 B 或源码开发）：

```sh
sudo apt-get update
sudo apt-get install -y curl tar xz-utils ca-certificates git tmux
```

SHE 要求 Node.js `^22.19.0 || >=24.0.0`。下面提供两种不依赖 `raw.githubusercontent.com` 的安装方式，二选一即可：

- **方式 A（默认推荐）**：直接下载 Node 24 LTS 二进制，校验 SHA-256 后解压到用户目录，不依赖 git/nvm。
- **方式 B（Gitee 兜底）**：当二进制镜像偶尔不稳定时，通过 Gitee 克隆 nvm 本体，再用 npmmirror 下载 Node 24。

##### 方式 A：直接安装 Node 二进制

以 `she` 用户执行：

```bash
NODE_DIR="$HOME/.local/share/node"
PRIMARY_NODE_BASE="${SHE_NODE_MIRROR:-https://npmmirror.com/mirrors/node/latest-v24.x}"
FALLBACK_NODE_BASE="https://nodejs.org/dist/latest-v24.x"
mkdir -p "$NODE_DIR"

case "$(uname -m)" in
  x86_64) NODE_ARCH=x64 ;;
  aarch64|arm64) NODE_ARCH=arm64 ;;
  *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

TMP_DIR="$(mktemp -d)"
cd "$TMP_DIR"

fetch_node() {
  local base="$1"
  curl -fsSL --retry 3 --connect-timeout 15 --max-time 120 "$base/SHASUMS256.txt" -o SHASUMS256.txt || return 1
  NODE_FILE="$(awk -v arch="$NODE_ARCH" '$2 ~ ("-linux-" arch "[.]tar[.]xz$") {print $2; exit}' SHASUMS256.txt)"
  [ -n "$NODE_FILE" ] || return 1
  curl -fL --retry 3 --connect-timeout 15 --max-time 300 "$base/$NODE_FILE" -o "$NODE_FILE" || return 1
  grep "  $NODE_FILE$" SHASUMS256.txt | sha256sum -c - || return 1
}

if ! fetch_node "$PRIMARY_NODE_BASE"; then
  echo "primary Node source failed, trying nodejs.org..." >&2
  rm -f SHASUMS256.txt "$NODE_FILE"
  fetch_node "$FALLBACK_NODE_BASE" || { echo "all Node mirrors failed" >&2; exit 1; }
fi

tar -xJf "$NODE_FILE" --strip-components=1 -C "$NODE_DIR"
cd "$HOME" && rm -rf "$TMP_DIR"
touch "$HOME/.bashrc"
grep -qF 'export PATH="$HOME/.local/share/node/bin:$PATH"' "$HOME/.bashrc" || \
  echo 'export PATH="$HOME/.local/share/node/bin:$PATH"' >> "$HOME/.bashrc"
export PATH="$HOME/.local/share/node/bin:$PATH"
node -v
command -v node
```

默认从 npmmirror 下载，失败时自动回退到 `nodejs.org`。如需指定其他镜像，可在执行前设置：

```sh
export SHE_NODE_MIRROR=https://npmmirror.com/mirrors/node/latest-v24.x
```

安装完成后，`command -v node` 应指向 `$HOME/.local/share/node/bin/node`。

##### 方式 B：通过 Gitee 克隆 nvm

如果方式 A 的镜像下载不稳定，可直接从 Gitee 克隆 nvm 本体，绕过 `raw.githubusercontent.com` 上的安装脚本。以 `she` 用户执行：

```bash
git clone --depth 1 --branch v0.40.1 https://gitee.com/mirrors/nvm.git "$HOME/.nvm"
touch "$HOME/.bashrc"
grep -qF 'export NVM_DIR="$HOME/.nvm"' "$HOME/.bashrc" || cat >> "$HOME/.bashrc" <<'EOF'
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
[ -s "$NVM_DIR/bash_completion" ] && \. "$NVM_DIR/bash_completion"
EOF
source "$HOME/.bashrc"
export NVM_NODEJS_ORG_MIRROR=https://npmmirror.com/mirrors/node
nvm install 24
nvm alias default 24
node -v
command -v node
```

`NVM_NODEJS_ORG_MIRROR` 让 nvm 通过 npmmirror 下载 Node，而不是直连 `nodejs.org`；如需其他镜像，替换该地址即可。安装完成后，`command -v node` 应指向 `$HOME/.nvm/versions/node/v24.../bin/node`。

无论使用方式 A 还是 B，最后都确认版本满足要求：

```sh
node -e "const v=process.versions.node.split('.').map(Number); process.exit(v[0]>=24 || (v[0]===22 && v[1]>=19) ? 0 : 1)" && echo "node ok"
```

方式 A 不需要 git；方式 B 和源码开发需要 git。

#### 3. 创建 rootless Docker（可选，Sandbox 需要）

Docker 不是 SHE core 启动的硬依赖；不装 Docker 也可以使用 companion、Core、Tasks 和直接 workspace 模式，但 Sandbox、Agent Migration 和容器化 Agent Runtime 需要它。SHE 不代你执行 `sudo`，也不自动安装 Docker。

管理员安装 Docker 官方包与 rootless 依赖（Ubuntu 示例；Debian 将仓库地址中的 `ubuntu` 改为 `debian`，其他发行版见 [docs/DOCKER-INSTALL.md](docs/DOCKER-INSTALL.md)）：

```sh
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y \
  docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin \
  docker-ce-rootless-extras uidmap dbus-user-session fuse-overlayfs slirp4netns
```

如果服务器只使用 rootless Docker，可禁用系统 root daemon（有别的业务依赖 root Docker 时跳过）：

```sh
sudo systemctl disable --now docker.service docker.socket
```

以 `she` 用户检查 subordinate UID/GID 映射：

```sh
grep -E "^$USER:" /etc/subuid /etc/subgid
```

有类似 `she:100000:65536` 的输出即可跳过；没有输出时由管理员追加，然后 `she` 重新登录 SSH：

```sh
sudo usermod --add-subuids 100000-165535 --add-subgids 100000-165535 she
```

管理员为 `she` 的 systemd user manager 委派 cgroup 控制器。Ubuntu/Debian 默认的 `user@.service` 只委派 `memory pids`，rootless Docker 因此无法应用 `--cpus`，创建 Sandbox 会报 `NanoCPUs can not be set...`：

```sh
sudo mkdir -p /etc/systemd/system/user@.service.d
printf '[Service]\nDelegate=cpu cpuset io memory pids\n' | sudo tee /etc/systemd/system/user@.service.d/10-rootless-resources.conf >/dev/null
sudo systemctl daemon-reload
```

配置后重启服务器；或退出 `she` 的所有会话后，由管理员执行 `sudo systemctl restart "user@$(id -u she).service"`，再重新登录。以 `she` 用户检查：

```sh
stat -fc %T /sys/fs/cgroup
# 期望输出 cgroup2fs
cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers
# 期望包含 cpuset cpu io memory pids
```

以 `she` 用户初始化并验证 rootless daemon：

```sh
dockerd-rootless-setuptool.sh install
systemctl --user enable --now docker
docker context use rootless
docker info --format '{{json .SecurityOptions}}'
docker info --format '{{json .Warnings}}'
docker run --rm --cpus 1 --memory 128m --pids-limit 64 hello-world
```

`SecurityOptions` 中应包含 `rootless`；`Warnings` 中不应出现 `No cpu cfs quota support`、`No cpu cfs period support` 或 `No cpuset support`。最后管理员开启 linger，保证退出 SSH 后用户级服务仍能运行：

```sh
sudo loginctl enable-linger she
loginctl show-user she -p Linger
```

预期 `Linger=yes`。若 `systemctl --user` 报错，先执行 `export XDG_RUNTIME_DIR="/run/user/$(id -u)"` 再重试。若 `/sys/fs/cgroup` 不是 `cgroup2fs`，说明宿主机未启用 unified cgroup v2；rootless Docker 的 CPU/Memory/PIDs 资源限制需要 cgroup v2，详见 [docs/DOCKER-INSTALL.md](docs/DOCKER-INSTALL.md)。

#### 4. 在 `she` 账户下安装 SHE

以 `she` 用户执行：

```sh
mkdir -p "$HOME/Applications/SHE"
cd "$HOME/Applications/SHE"
curl -fsSLO https://pancong0711.github.io/she/start.sh
tmux new -s she
```

在 tmux 会话内启动首次安装：

```sh
cd "$HOME/Applications/SHE"
SHE_HOME="$HOME/Applications/SHE" SHE_NO_BROWSER=1 bash start.sh
```

看到 companion 启动后，按 `Ctrl-b` 再按 `d` 退出 tmux。另开一个 SSH 会话验证：

```sh
curl -fsS http://127.0.0.1:8787/api/health
ss -ltnp | grep ':8787'
```

监听地址应为 `127.0.0.1:8787`，不是 `0.0.0.0:8787`。此时还没有安装 Core，下一步在 PWA 里完成。

#### 5. 在本地局域网电脑打开 PWA

在本地电脑执行（不是在服务器上）：

```sh
ssh -N -L 8787:127.0.0.1:8787 she@192.168.1.10
```

保持该终端打开，然后在本地浏览器访问：

```text
http://127.0.0.1:8787
```

此时浏览器访问的是本机 `127.0.0.1:8787`，属于安全上下文，可以安装 PWA 并使用 Service Worker。进入页面后：

1. **Install & Doctor → 安装 Core**；
2. 在 Dashboard 确认 companion / control-plane / broker 状态；
3. 在 Setup / Settings 配置 Provider、模型凭据、Workspace、Connector；
4. 如已配置 rootless Docker，确认 Docker 状态为 `ready-rootless`；
5. 按需安装 Sandbox 镜像与 Agent recipe。

如果这台电脑本机已经运行过 SHE 并打开过 `http://127.0.0.1:8787`，建议换一个本地端口（例如 `18787`），避免浏览器把本地实例和服务器实例当作同一 Origin，混用 Service Worker 与本地存储。服务器 companion 需要允许该 Origin，以 `she` 用户启动时加上：

```sh
SHE_ALLOWED_ORIGINS='http://127.0.0.1:18787,http://127.0.0.1:8787,http://localhost:8787' \
SHE_NO_BROWSER=1 \
SHE_HOME="$HOME/Applications/SHE" \
"$HOME/Applications/SHE/bin/she"
```

本地隧道相应改为：

```sh
ssh -N -L 18787:127.0.0.1:8787 she@192.168.1.10
```

然后访问 `http://127.0.0.1:18787`。

#### 6. 退出 SSH 与重启后的常驻

tmux 只能避免 SSH 断开时进程退出，服务器重启后仍需要人工启动。长期运行推荐：

1. 在 PWA **Settings → 登录自启动** 启用 user systemd service（`~/.config/systemd/user/she-companion.service`）；
2. 确认管理员已执行 `loginctl enable-linger she`；
3. 如有自定义 `SHE_ALLOWED_ORIGINS` 等环境变量，用 `systemctl --user edit she-companion.service` 增加 `[Service]` 下的 `Environment=...`，再执行 `systemctl --user daemon-reload` 并重启服务。

#### 7. 可选：一台局域网网关机共享给多台设备

如果手机、平板等设备无法各自建立 SSH 隧道，可在局域网网关机（假设 `192.168.1.50`）执行：

```sh
ssh -N -g -L 0.0.0.0:18787:127.0.0.1:8787 she@192.168.1.10
```

服务器 companion 同样要把网关 Origin 加入 `SHE_ALLOWED_ORIGINS`，例如 `http://192.168.1.50:18787`。其他设备打开 `http://192.168.1.50:18787`，并在 PWA 的 Setup / Settings 中将 Companion URL 设置为同一地址。

注意：

- SSH 只加密“客户端/网关 ↔ 服务器”这一段；共享网关模式到其他局域网设备通常是明文 HTTP，只适合可信内网；
- `http://192.168.x.x` 不是浏览器安全上下文，通常无法安装 PWA 或注册 Service Worker；完整 PWA 体验请用每客户端 localhost 隧道或 HTTPS 反向代理；
- companion 具备安装、代理凭据和 Docker 操作能力，不要直接暴露到公网；
- 不要为了省事把 `she` 加入 root Docker 的 `docker` 组，也不要直接映射 8787 到公网。

### 高级安装方式

如果需要固定 bundle 和 SHA-256：

```sh
bash scripts/install-companion.sh she-companion-<version>.tar.gz \
  --sha256 <sha256>
~/.local/share/she/bin/she
```

源码开发模式：

```sh
pnpm install
pnpm pwa:build
pnpm companion
```

开发模式直接运行 companion，不等同于安装后的 supervised launcher。

## 初始原则

- 独立仓库、独立发布节奏；
- 协议优先：`feishu4dsh` 只依赖 `she` 的公开协议/客户端，`she` 不反向依赖 `feishu4dsh`；
- gateway、agent、sandbox 是三个边界平面，不是三个互不相干的业务模块；
- 任务、队列、路由、策略和状态机统一归控制面核心，避免泄漏到 gateway/agent/sandbox；
- 飞书 SDK、dsh 宿主类型、Docker socket 都不进入核心包；
- 先实现可独立测试的 core/control，再接 adapter 与 broker；
- **推荐一个 sandbox 只运行一个 agent 实例**：独立 workspace、凭据和资源边界，多个 agent 通过多个 sandbox + SHE Topic/Task/AgentSession 协同，而不是共享同一容器。
- **推荐本机不安装 AI Agent**：Agent runtime 与工具安装在 `she-sandbox` 内，使用独立 workspace、凭据和资源边界；宿主 OpenCode（`host:opencode-default`）仅保留为可选 legacy 兼容路径，不是默认、不是 preflight 必需项。

## 仓库结构

```text
packages/
  protocol/       # 公共协议、版本、capability、错误模型
  core/           # 领域实体与任务/Topic 状态机
  gateway-sdk/    # channel adapter 契约
  agent-sdk/      # agent runtime adapter 契约
  sandbox-sdk/    # sandbox provider 契约
  agent-runtime/  # 通用 Agent Runtime WebService/sidecar 契约与 client
  approval/       # Approval Kernel、policy、grant、signed actor
  backup/         # Group Backup 快照、加密、上传、恢复
  baidu-pcs/      # 百度网盘 PCS/OAuth/remote-root 客户端
  client/         # 供 feishu4dsh/CLI 使用的公开客户端
  control/        # 控制面用例、队列、调度和 worker
  store-sqlite/   # SQLite repository、migration、UnitOfWork
  credential-store/ # host-side provider credential store
  model-proxy/    # host-side credential proxy 与 capability
  cli/            # CLI
  adapters/
    agent-opencode/
    agent-qwen-code/
    agent-dsh/
    agent-qoder/
    sandbox-docker/
apps/
  control-plane/  # control daemon
  broker/         # sandbox broker daemon
  companion/      # stable local app shell / PWA host
  pwa/            # Vue PWA
```

## 开发命令

```sh
pnpm install
pnpm typecheck
pnpm test
```

当前 dev 通道：Companion `0.8.88-dev.1` / Core `0.4.85-dev.1`；M0–M3 基线、M4 SHE 侧契约、M6 PWA 控制台与 M7 分层更新已完成主要闭环。PWA 已覆盖 Topic/Task/Chat/Agent/Schedule/Sandbox/Workspace/Model Access/Packages/Install & Doctor；Broker 支持 rootless Docker lifecycle、host mount 授权、broker-managed shared workspace（`/shared/<id>` 一写多读、可选 TTL）、model-proxy internal network、Agent HTTP UDS tunnel、容器 recreate、egress→model-proxy conversion 与 Agent image identity pin。OpenCode/Qwen/dsh/Kimi/MCode（含 MCode no-subagent）/Claude Code（ACP + GLM Anthropic Messages）/OpenAI Codex（ACP + Responses API）已有 sandbox runtime driver、共享 ACP/配置策略底座与真实 Docker E2E；Teams 支持受控 Sandbox Agent 快捷创建、首 Agent 默认 Coordinator、显式默认 Coordinator grant 与单 Team 归属约束；钉钉 (dws) Connector 支持 companion/PWA 进程纳管、scoped token、custom 桥接（`scripts/dws-she-bridge.mjs`）、`/session` 与 `/compact`，以及 DWS→SHE→Codex sandbox 的任务等待与结果回传；feishu4dsh connector 固定为已审核的 0.31.2（包含 lib、钉钉入站 HTTP 签名下载修复、AI Card 任务进度/DSH 流式刷新、card.outbound 能力诚实修正、A2/E1/E2 任务目标路由、终态信封、入站附件上传、飞书话题锚点/卡片目标持久化与 SHE packages v0.1.6 依赖）；OS keychain、浏览器 E2E、Windows/macOS Docker Desktop 验收仍待推进。

## PWA 本地控制台

也可以直接在 PWA 中下载：

```text
start.bat       # Windows
start.command   # macOS
start.sh        # macOS/Linux
```

这些 launcher 会下载 checksum-verified companion bundle、安装到用户目录并启动本地页面。

```sh
# 可选：开发态用户级检查/安装 pnpm（不请求 root）
bash scripts/bootstrap-user.sh --check
bash scripts/bootstrap-user.sh --install-pnpm

pnpm pwa:build
pnpm companion
# 或兼容别名：pnpm pwa:serve
# http://127.0.0.1:8787

# core bundle（供 companion 更新使用）
pnpm build:core
bash scripts/install-core-bundle.sh "artifacts/core/$(node -e "process.stdout.write(require('./artifacts/core/release-manifest.json').bundle.file)")" --core-root "$HOME/.local/share/she/core"
```

- 本地同源模式：`http://127.0.0.1:8787`
- GitHub Pages 静态 PWA：`https://pancong0711.github.io/she/`
- Pages 页面连接本地 companion：`http://127.0.0.1:8787`

本地 PWA host 只绑定 loopback，并将 `/v1/*` 代理到 control-plane Unix socket。

## 文档

- [初始架构评审](docs/architecture-review.md)
- [第三方依赖与作者归因清单](THIRD_PARTY_NOTICES.md)
- [与 feishu4dsh 的兼容边界](docs/compatibility-feishu4dsh.md)
- [feishu4dsh 接入 SHE：设计与版本依赖说明](docs/feishu4dsh-integration.md)
- [需求基线](docs/REQUIREMENTS.md)
- [任务执行单](docs/TASKS.md)
- [任务单：dsh 0.3.0-rc.2 升级与 dsh-web 下线](docs/20261215-任务-dsh-0.3.0升级与dsh-web下线.md)
- [协同检查：feishu4dsh（dsh 0.3.0 升级与 dsh-web 下线）](docs/20261215-协同检查-feishu4dsh-dsh-0.3.0升级.md)
- [已确认决策](docs/DECISIONS.md)
- [产品愿景与形态](docs/PRODUCT-VISION.md)
- [对 feishu4dsh 评审的回复](docs/20261125-feishu4dsh-review-response.md)
- [Topic 串行队列与任务租约](docs/QUEUE-LEASE.md)
- [SQLite 持久化存储](docs/STORE-SQLITE.md)
- [任务执行器与 fake agent 闭环](docs/TASK-RUNNER.md)
- [公开包打包与发布](docs/PUBLISHING.md)
- [0.1.0 公开包 Release](docs/RELEASE-0.1.0-PACKAGES.md)
- [对 feishu4dsh 下一步建议的回复](docs/20261125-feishu4dsh-next-steps-response.md)
- [SHE core bundle 0.1.0](docs/RELEASE-0.1.0-CORE.md)
- [SHE core 0.2.0 发布说明](docs/RELEASE-0.2.0-CORE.md)
- [SHE core 0.2.1 发布说明](docs/RELEASE-0.2.1-CORE.md)
- [SHE core 0.2.2 发布说明](docs/RELEASE-0.2.2-CORE.md)
- [SHE core 0.2.3 发布说明](docs/RELEASE-0.2.3-CORE.md)
- [SHE core 0.3.0 发布说明](docs/RELEASE-0.3.0-CORE.md)
- [SHE core 0.3.1 发布说明](docs/RELEASE-0.3.1-CORE.md)
- [SHE core 0.3.2 发布说明](docs/RELEASE-0.3.2-CORE.md)
- [SHE core 0.3.3 发布说明](docs/RELEASE-0.3.3-CORE.md)
- [SHE core 0.3.4 发布说明](docs/RELEASE-0.3.4-CORE.md)
- [SHE core 0.3.5 发布说明](docs/RELEASE-0.3.5-CORE.md)
- [SHE core 0.3.6 发布说明](docs/RELEASE-0.3.6-CORE.md)
- [SHE core 0.3.7 发布说明](docs/RELEASE-0.3.7-CORE.md)
- [SHE core 0.3.8 发布说明](docs/RELEASE-0.3.8-CORE.md)
- [SHE core 0.3.9 发布说明](docs/RELEASE-0.3.9-CORE.md)
- [SHE core 0.3.10 发布说明](docs/RELEASE-0.3.10-CORE.md)
- [SHE core 0.3.11 发布说明](docs/RELEASE-0.3.11-CORE.md)
- [SHE core 0.3.12 发布说明](docs/RELEASE-0.3.12-CORE.md)
- [SHE core 0.3.13 发布说明](docs/RELEASE-0.3.13-CORE.md)
- [SHE core 0.3.14 发布说明](docs/RELEASE-0.3.14-CORE.md)
- [SHE core 0.3.15 发布说明](docs/RELEASE-0.3.15-CORE.md)
- [SHE core 0.3.16 发布说明](docs/RELEASE-0.3.16-CORE.md)
- [SHE core 0.3.17 发布说明](docs/RELEASE-0.3.17-CORE.md)
- [SHE core 0.3.18 发布说明](docs/RELEASE-0.3.18-CORE.md)
- [SHE core 0.3.19 发布说明](docs/RELEASE-0.3.19-CORE.md)
- [SHE core 0.3.20 发布说明](docs/RELEASE-0.3.20-CORE.md)
- [SHE core 0.3.21 发布说明](docs/RELEASE-0.3.21-CORE.md)
- [SHE core 0.3.22 发布说明](docs/RELEASE-0.3.22-CORE.md)
- [SHE core 0.3.23 发布说明](docs/RELEASE-0.3.23-CORE.md)
- [SHE core 0.3.24 发布说明](docs/RELEASE-0.3.24-CORE.md)
- [SHE core 0.3.25 发布说明](docs/RELEASE-0.3.25-CORE.md)
- [SHE core 0.3.27 发布说明](docs/RELEASE-0.3.27-CORE.md)
- [SHE core 0.3.28 发布说明](docs/RELEASE-0.3.28-CORE.md)
- [SHE core 0.3.29 发布说明](docs/RELEASE-0.3.29-CORE.md)
- [SHE core 0.3.30 发布说明](docs/RELEASE-0.3.30-CORE.md)
- [SHE core 0.3.31 发布说明](docs/RELEASE-0.3.31-CORE.md)
- [SHE core 0.3.32 发布说明](docs/RELEASE-0.3.32-CORE.md)
- [SHE companion bundle 0.1.0](docs/RELEASE-0.1.0-COMPANION.md)
- [Control-plane gateway.v1 server](docs/CONTROL-PLANE-SERVER.md)
- [OpenCode agent adapter](docs/OPENCODE-ADAPTER.md)
- [Sandbox Broker 与 Docker provider](docs/SANDBOX-BROKER.md)
- [M4 feishu4dsh 薄接入设计](docs/M4-FEISHU4DSH-THIN-ADAPTER.md)
- [从 secretary 迁移](docs/MIGRATION-FROM-SECRETARY.md)
- [PWA 本地控制台](docs/PWA.md)
- [ADR-0001：稳定 companion + 可更新 core](docs/ADR-0001-companion-core-split.md)
- [Companion ↔ Core 契约 v1](docs/COMPANION-CORE-CONTRACT.md)
- [环境检查与安装边界](docs/ENVIRONMENT-BOOTSTRAP.md)
- [Agent Worker 与 PWA Chat](docs/AGENT-WORKER.md)
- [AI Agent 本机发现与容器化迁移](docs/AGENT-MIGRATION.md)
- [软件包、运行时与依赖目录](docs/PACKAGES.md)
- [Docker 安装方法](docs/DOCKER-INSTALL.md)
- [局域网服务器安装 SHE 并通过 SSH 打开 PWA](docs/SERVER-LAN-DEPLOYMENT.md)
- [无登录/远程部署的后台常驻与环境检查](docs/HEADLESS-PERSISTENCE.md)
- [平台能力与支持矩阵](docs/PLATFORM-SUPPORT.md)
- [Workspace 授权与叶子目录策略](docs/WORKSPACES.md)
- [feishu4dsh 复用与分工建议](docs/20261127-feishu4dsh-reuse-proposal.md)
- [feishu4dsh 侧复核：message 回执与任务目标映射](docs/20261127-需求-feishu4dsh-SHE-gateway-message-result回执与任务目标映射.md)
- [SHE gateway 直接消息与命令语义](docs/20261127-需求-SHE-gateway直接消息与命令语义.md)
- [对比：assignment-assistant launcher/engine 与 SHE companion](docs/20261127-对比-assignment-assistant-launcher-engine与SHE-companion.md)
- [SHE companion 0.2.0 发布说明](docs/RELEASE-0.2.0-COMPANION.md)
- [SHE companion 0.2.1 发布说明](docs/RELEASE-0.2.1-COMPANION.md)
- [ADR-0009：页面请求、supervisor 执行的 companion 更新](docs/ADR-0009-supervised-companion-update.md)（原 ADR-0003 重编）
- [ADR-0004：稳定 Companion Launcher](docs/ADR-0004-stable-companion-launcher.md)
- [ADR-0005：App Shell、Launcher 与 Core 三层发布模型](docs/ADR-0005-app-shell-release-model.md)
- [Companion 登录自启动](docs/AUTOSTART.md)
- [Gateway 配置与 feishu4dsh 连接状态](docs/GATEWAY.md)
- [Task Report Artifacts](docs/ARTIFACTS.md)
- [Sandbox 镜像与默认资源](docs/SANDBOX-IMAGES.md)
- [Sandbox 镜像获取 fallback 实测](docs/SANDBOX-IMAGE-FALLBACKS.md)
- [更新中心与下载进度设计](docs/UPDATE-CENTER-AND-PROGRESS.md)
- [文件保存、清理与卸载](docs/STORAGE-AND-UNINSTALL.md)
- [Sandbox 生命周期、Agent 版本与 Workspace 关系](docs/SANDBOX-LIFECYCLE.md)
- [Agent Runtime Recipes：sandbox 自带 agent](docs/AGENT-RUNTIME-RECIPES.md)
- [Sandboxes 页面与容器创建](docs/SANDBOXES.md)
- [多 Agent 任务路由设计](docs/MULTI-AGENT-ROUTING.md)
- [PWA 控制面、调试能力与 CLI 路线](docs/CONTROL-SURFACE-AND-CLI-ROADMAP.md)
- [SHE CLI 首版](docs/CLI.md)
- [Topic / Binding / AgentSession 管理 API](docs/TOPIC-MANAGEMENT-API.md)
- [需求：Sandbox Agent 通过 Chat 执行任务](docs/20261130-需求-Sandbox-Agent-Chat-Worker.md)
- [长任务计划：多 Agent 运行面](docs/20261130-长任务计划-多Agent运行面.md)
- [Sandbox Agent 配置与诊断](docs/SANDBOX-AGENT-CONFIG.md)
- [Topic 中心的可视化管理与执行模型](docs/TOPIC-CENTRIC-MANAGEMENT-MODEL.md)
- [全局迭代与反馈双轨任务计划](docs/20261130-任务计划-全局迭代与反馈双轨.md)
- [需求：Topic/Conversation/AgentSession](docs/20261130-需求-Topic-Conversation-AgentSession.md)
- [需求：Task target 与 Lane](docs/20261130-需求-TaskTarget与Lane并发.md)
- [需求：PWA 管理工作台](docs/20261130-需求-PWA-管理工作台.md)
- [SHE companion 0.3.0 发布说明](docs/RELEASE-0.3.0-COMPANION.md)
- [SHE companion 0.3.1 发布说明](docs/RELEASE-0.3.1-COMPANION.md)
- [SHE companion 0.3.2 发布说明](docs/RELEASE-0.3.2-COMPANION.md)
- [SHE companion 0.3.3 发布说明](docs/RELEASE-0.3.3-COMPANION.md)
- [SHE companion 0.3.4 发布说明](docs/RELEASE-0.3.4-COMPANION.md)
- [SHE companion 0.3.5 发布说明](docs/RELEASE-0.3.5-COMPANION.md)
- [SHE companion 0.3.6 发布说明](docs/RELEASE-0.3.6-COMPANION.md)
- [SHE companion 0.3.7 发布说明](docs/RELEASE-0.3.7-COMPANION.md)
- [SHE companion 0.3.8 发布说明](docs/RELEASE-0.3.8-COMPANION.md)
- [SHE companion 0.3.9 发布说明](docs/RELEASE-0.3.9-COMPANION.md)
- [SHE companion 0.4.0 发布说明](docs/RELEASE-0.4.0-COMPANION.md)
- [SHE companion 0.4.1 发布说明](docs/RELEASE-0.4.1-COMPANION.md)
- [SHE companion 0.4.2 发布说明](docs/RELEASE-0.4.2-COMPANION.md)
- [SHE companion 0.4.3 发布说明](docs/RELEASE-0.4.3-COMPANION.md)
- [SHE companion 0.4.4 发布说明](docs/RELEASE-0.4.4-COMPANION.md)
- [SHE companion 0.4.5 发布说明](docs/RELEASE-0.4.5-COMPANION.md)
- [SHE companion 0.4.6 发布说明](docs/RELEASE-0.4.6-COMPANION.md)
- [SHE companion 0.4.7 发布说明](docs/RELEASE-0.4.7-COMPANION.md)
- [SHE companion 0.4.8 发布说明](docs/RELEASE-0.4.8-COMPANION.md)
- [SHE companion 0.4.9 发布说明](docs/RELEASE-0.4.9-COMPANION.md)
- [SHE companion 0.5.0 发布说明](docs/RELEASE-0.5.0-COMPANION.md)
- [SHE companion 0.6.0 发布说明](docs/RELEASE-0.6.0-COMPANION.md)
- [SHE companion 0.7.0 发布说明](docs/RELEASE-0.7.0-COMPANION.md)
- [SHE companion 0.7.1 发布说明](docs/RELEASE-0.7.1-COMPANION.md)
- [SHE companion 0.7.2 发布说明](docs/RELEASE-0.7.2-COMPANION.md)
- [SHE companion 0.7.3 发布说明](docs/RELEASE-0.7.3-COMPANION.md)
- [SHE companion 0.7.4 发布说明](docs/RELEASE-0.7.4-COMPANION.md)
- [SHE companion 0.7.5 发布说明](docs/RELEASE-0.7.5-COMPANION.md)
- [SHE companion 0.7.6 发布说明](docs/RELEASE-0.7.6-COMPANION.md)
- [SHE companion 0.7.7 发布说明](docs/RELEASE-0.7.7-COMPANION.md)
- [SHE companion 0.7.8 发布说明](docs/RELEASE-0.7.8-COMPANION.md)
- [SHE companion 0.7.9 发布说明](docs/RELEASE-0.7.9-COMPANION.md)
- [SHE companion 0.7.10 发布说明](docs/RELEASE-0.7.10-COMPANION.md)
- [SHE companion 0.7.11 发布说明](docs/RELEASE-0.7.11-COMPANION.md)
- [SHE companion 0.7.12 发布说明](docs/RELEASE-0.7.12-COMPANION.md)
- [SHE companion 0.7.13 发布说明](docs/RELEASE-0.7.13-COMPANION.md)
- [SHE companion 0.7.14 发布说明](docs/RELEASE-0.7.14-COMPANION.md)
- [SHE companion 0.7.15 发布说明](docs/RELEASE-0.7.15-COMPANION.md)
- [SHE companion 0.7.16 发布说明](docs/RELEASE-0.7.16-COMPANION.md)
- [SHE companion 0.7.17 发布说明](docs/RELEASE-0.7.17-COMPANION.md)
- [SHE companion 0.7.18 发布说明](docs/RELEASE-0.7.18-COMPANION.md)
- [SHE companion 0.7.19 发布说明](docs/RELEASE-0.7.19-COMPANION.md)
- [SHE companion 0.7.20 发布说明](docs/RELEASE-0.7.20-COMPANION.md)
- [SHE companion 0.7.21 发布说明](docs/RELEASE-0.7.21-COMPANION.md)
- [SHE companion 0.7.22 发布说明](docs/RELEASE-0.7.22-COMPANION.md)
- [SHE companion 0.7.23 发布说明](docs/RELEASE-0.7.23-COMPANION.md)
- [SHE companion 0.7.24 发布说明](docs/RELEASE-0.7.24-COMPANION.md)
- [SHE companion 0.7.25 发布说明](docs/RELEASE-0.7.25-COMPANION.md)
- [SHE companion 0.7.26 发布说明](docs/RELEASE-0.7.26-COMPANION.md)
- [SHE companion 0.7.27 发布说明](docs/RELEASE-0.7.27-COMPANION.md)
- [SHE companion 0.7.28 发布说明](docs/RELEASE-0.7.28-COMPANION.md)
- [SHE companion 0.7.29 发布说明](docs/RELEASE-0.7.29-COMPANION.md)
- [SHE companion 0.7.30 发布说明](docs/RELEASE-0.7.30-COMPANION.md)
- [SHE companion 0.7.31 发布说明](docs/RELEASE-0.7.31-COMPANION.md)
- [SHE companion 0.7.32 发布说明](docs/RELEASE-0.7.32-COMPANION.md)
- [SHE companion 0.7.33 发布说明](docs/RELEASE-0.7.33-COMPANION.md)
- [SHE companion 0.7.34 发布说明](docs/RELEASE-0.7.34-COMPANION.md)
- [SHE companion 0.7.35 发布说明](docs/RELEASE-0.7.35-COMPANION.md)
- [SHE companion 0.7.36 发布说明](docs/RELEASE-0.7.36-COMPANION.md)
- [SHE companion 0.7.37 发布说明](docs/RELEASE-0.7.37-COMPANION.md)
- [SHE companion 0.7.38 发布说明](docs/RELEASE-0.7.38-COMPANION.md)
- [SHE companion 0.7.39 发布说明](docs/RELEASE-0.7.39-COMPANION.md)
- [SHE companion 0.7.41 发布说明](docs/RELEASE-0.7.41-COMPANION.md)
- [SHE companion 0.7.42 发布说明](docs/RELEASE-0.7.42-COMPANION.md)
- [SHE companion 0.7.43 发布说明](docs/RELEASE-0.7.43-COMPANION.md)
- [SHE companion 0.7.44 发布说明](docs/RELEASE-0.7.44-COMPANION.md)
- [SHE companion 0.7.45 发布说明](docs/RELEASE-0.7.45-COMPANION.md)
- [SHE companion 0.7.46 发布说明](docs/RELEASE-0.7.46-COMPANION.md)
- [SHE companion 0.7.47 发布说明](docs/RELEASE-0.7.47-COMPANION.md)
- [SHE companion 0.7.48 发布说明](docs/RELEASE-0.7.48-COMPANION.md)
- [SHE companion 0.7.49 发布说明](docs/RELEASE-0.7.49-COMPANION.md)
- [SHE core 0.3.34 发布说明](docs/RELEASE-0.3.34-CORE.md)
- [SHE companion 0.7.50 发布说明](docs/RELEASE-0.7.50-COMPANION.md)
- [SHE core 0.3.35 发布说明](docs/RELEASE-0.3.35-CORE.md)
- [SHE companion 0.7.51 发布说明](docs/RELEASE-0.7.51-COMPANION.md)
- [SHE core 0.3.36 发布说明](docs/RELEASE-0.3.36-CORE.md)
- [SHE companion 0.7.52 发布说明](docs/RELEASE-0.7.52-COMPANION.md)
- [SHE core 0.3.37 发布说明](docs/RELEASE-0.3.37-CORE.md)
- [SHE companion 0.7.53 发布说明](docs/RELEASE-0.7.53-COMPANION.md)
- [SHE core 0.3.38 发布说明](docs/RELEASE-0.3.38-CORE.md)
- [SHE companion 0.7.54 发布说明](docs/RELEASE-0.7.54-COMPANION.md)
- [SHE core 0.3.39 发布说明](docs/RELEASE-0.3.39-CORE.md)
- [SHE companion 0.7.55 发布说明](docs/RELEASE-0.7.55-COMPANION.md)
- [SHE companion 0.7.56 发布说明](docs/RELEASE-0.7.56-COMPANION.md)
- [SHE companion 0.7.57 发布说明](docs/RELEASE-0.7.57-COMPANION.md)
- [SHE companion 0.7.58 发布说明](docs/RELEASE-0.7.58-COMPANION.md)
- [SHE companion 0.7.59 发布说明](docs/RELEASE-0.7.59-COMPANION.md)
- [SHE companion 0.7.60 发布说明](docs/RELEASE-0.7.60-COMPANION.md)
- [SHE companion 0.7.61 发布说明](docs/RELEASE-0.7.61-COMPANION.md)
- [SHE companion 0.7.62 发布说明](docs/RELEASE-0.7.62-COMPANION.md)
- [SHE companion 0.8.2 发布说明](docs/RELEASE-0.8.2-COMPANION.md)
- [SHE core 0.4.2 发布说明](docs/RELEASE-0.4.2-CORE.md)
- [SHE companion 0.8.1 发布说明](docs/RELEASE-0.8.1-COMPANION.md)
- [SHE core 0.4.1 发布说明](docs/RELEASE-0.4.1-CORE.md)
- [SHE companion 0.8.0 发布说明](docs/RELEASE-0.8.0-COMPANION.md)
- [SHE core 0.4.0 发布说明](docs/RELEASE-0.4.0-CORE.md)
- [SHE companion 0.7.99 发布说明](docs/RELEASE-0.7.99-COMPANION.md)
- [SHE core 0.3.69 发布说明](docs/RELEASE-0.3.69-CORE.md)
- [SHE companion 0.7.98 发布说明](docs/RELEASE-0.7.98-COMPANION.md)
- [SHE core 0.3.68 发布说明](docs/RELEASE-0.3.68-CORE.md)
- [SHE companion 0.7.97 发布说明](docs/RELEASE-0.7.97-COMPANION.md)
- [SHE core 0.3.67 发布说明](docs/RELEASE-0.3.67-CORE.md)
- [SHE companion 0.7.96 发布说明](docs/RELEASE-0.7.96-COMPANION.md)
- [SHE companion 0.7.95 发布说明](docs/RELEASE-0.7.95-COMPANION.md)
- [SHE companion 0.7.94 发布说明](docs/RELEASE-0.7.94-COMPANION.md)
- [SHE companion 0.7.93 发布说明](docs/RELEASE-0.7.93-COMPANION.md)
- [SHE companion 0.7.92 发布说明](docs/RELEASE-0.7.92-COMPANION.md)
- [SHE companion 0.7.91 发布说明](docs/RELEASE-0.7.91-COMPANION.md)
- [SHE core 0.3.66 发布说明](docs/RELEASE-0.3.66-CORE.md)
- [SHE companion 0.7.75 发布说明](docs/RELEASE-0.7.75-COMPANION.md)
- [SHE core 0.3.55 发布说明](docs/RELEASE-0.3.55-CORE.md)
- [SHE core 0.3.54 发布说明](docs/RELEASE-0.3.54-CORE.md)
- [SHE companion 0.7.74 发布说明](docs/RELEASE-0.7.74-COMPANION.md)
- [SHE core 0.3.53 发布说明](docs/RELEASE-0.3.53-CORE.md)
- [SHE companion 0.7.73 发布说明](docs/RELEASE-0.7.73-COMPANION.md)
- [SHE core 0.3.52 发布说明](docs/RELEASE-0.3.52-CORE.md)
- [SHE companion 0.7.72 发布说明](docs/RELEASE-0.7.72-COMPANION.md)
- [SHE core 0.3.51 发布说明](docs/RELEASE-0.3.51-CORE.md)
- [SHE companion 0.7.71 发布说明](docs/RELEASE-0.7.71-COMPANION.md)
- [SHE core 0.3.50 发布说明](docs/RELEASE-0.3.50-CORE.md)
- [SHE companion 0.7.70 发布说明](docs/RELEASE-0.7.70-COMPANION.md)
- [SHE core 0.3.49 发布说明](docs/RELEASE-0.3.49-CORE.md)
- [SHE companion 0.7.69 发布说明](docs/RELEASE-0.7.69-COMPANION.md)
- [SHE core 0.3.48 发布说明](docs/RELEASE-0.3.48-CORE.md)
- [SHE companion 0.7.68 发布说明](docs/RELEASE-0.7.68-COMPANION.md)
- [SHE core 0.3.47 发布说明](docs/RELEASE-0.3.47-CORE.md)
- [SHE companion 0.7.67 发布说明](docs/RELEASE-0.7.67-COMPANION.md)
- [SHE core 0.3.46 发布说明](docs/RELEASE-0.3.46-CORE.md)
- [SHE companion 0.7.66 发布说明](docs/RELEASE-0.7.66-COMPANION.md)
- [SHE companion 0.7.65 发布说明](docs/RELEASE-0.7.65-COMPANION.md)
- [SHE core 0.3.45 发布说明](docs/RELEASE-0.3.45-CORE.md)
- [SHE companion 0.7.64 发布说明](docs/RELEASE-0.7.64-COMPANION.md)
- [SHE core 0.3.44 发布说明](docs/RELEASE-0.3.44-CORE.md)
- [SHE companion 0.7.63 发布说明](docs/RELEASE-0.7.63-COMPANION.md)
- [SHE core 0.3.43 发布说明](docs/RELEASE-0.3.43-CORE.md)
- [SHE core 0.3.42 发布说明](docs/RELEASE-0.3.42-CORE.md)
- [SHE core 0.3.41 发布说明](docs/RELEASE-0.3.41-CORE.md)
- [SHE core 0.3.40 发布说明](docs/RELEASE-0.3.40-CORE.md)
- [Public packages compatibility update](docs/RELEASE-0.1.0-PACKAGES.2.md)
- [feishu4dsh 侧复核：切换到 SHE packages.1](docs/20261127-需求-feishu4dsh-切换到SHE-packages.1.md)
- [Public packages direct-message update](docs/RELEASE-0.1.1-PACKAGES.1.md)
- [feishu4dsh R71 兼容性核查](docs/20261127-feishu4dsh-r71-compatibility.md)
- [ADR-0002：不请求、不执行 root](docs/ADR-0002-no-root-privilege-policy.md)
- [部署命名与本地约定](docs/DEPLOYMENT.md)
- [对 feishu4dsh 第二轮反馈的回复](docs/20261125-feishu4dsh-feedback-response.md)

## 状态

> 开发中基线：接口、协议、sandbox/broker 安全边界仍在迭代，暂不建议用于生产环境。

M0–M3 完成；M4 SHE 侧完成；M6 PWA 骨架与只读 Dashboard/Tasks 完成；下一步 T6.3 sandbox/agent 只读面板与 feishu4dsh 实际接入（T4.6）。
