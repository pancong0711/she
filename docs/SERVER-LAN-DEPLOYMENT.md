# 局域网服务器安装 SHE 并通过 SSH 打开 PWA

> 日期：2026-12-16
> 适用：Linux 服务器（以 Ubuntu/Debian 为主）、无桌面环境、局域网内通过 SSH 访问
> 关联：[Rootless Docker 安装方法](DOCKER-INSTALL.md)、[后台常驻与环境检查](HEADLESS-PERSISTENCE.md)、[Companion 登录自启动](AUTOSTART.md)、[文件保存、清理与卸载](STORAGE-AND-UNINSTALL.md)

## 1. 目标与架构

本文按逻辑顺序说明如何在一台局域网 Linux 服务器上完成：

1. 创建专用普通用户（不使用 root 运行 SHE）；
2. 安装 Node.js、curl、tar 等运行时；
3. 以普通用户初始化 rootless Docker（sandbox 需要，非 core 必需）；
4. 安装 SHE App Shell / companion，并通过 PWA 安装 Core；
5. 在局域网客户端通过 SSH 隧道打开服务器上的 PWA 页面；
6. 可选：让 companion、rootless Docker 在退出 SSH 后继续常驻。

最终链路：

```text
局域网客户端浏览器
  │  http://127.0.0.1:8787
  ▼
SSH 本地端口转发（客户端 ↔ 服务器，加密）
  │  -L 8787:127.0.0.1:8787
  ▼
服务器 127.0.0.1:8787  SHE companion
  ├─ 静态 PWA（manifest + service worker）
  ├─ /v1/*       → control-plane Unix socket
  └─ /broker/v1/* → sandbox broker Unix socket
```

关键限制：

- **SHE companion 只监听 `127.0.0.1:8787`**，当前实现没有把它直接绑定到 `0.0.0.0` 的开关；
- 因此局域网访问要通过 SSH 端口转发（推荐）或反向代理，不能直接访问 `http://服务器IP:8787`；
- 浏览器把 `http://127.0.0.1:8787` 视为安全上下文，完整 PWA 安装和 Service Worker 可用；
- 服务器首次安装/更新需要能访问 `pancong0711.github.io` 和 `github.com` 的 GitHub Release；
- 模型 Provider 与 Docker 镜像访问使用各自网络，不在本文范围内。

约定：

- `admin` 表示有 `sudo` 权限的管理员账号；只用于安装系统软件、创建用户、配置 linger 等系统级步骤；
- `she` 表示运行 SHE 和 rootless Docker 的普通用户；
- 除明确标注 `sudo` 的命令外，其余命令都以 `she` 用户执行。

---

## 2. 创建专用普通用户

不要把 SHE、agent 或 rootless Docker 放在 `root` 下运行，也不要把 SHE 用户加入 root Docker 的 `docker` 组。

### 2.1 创建用户

管理员在服务器上执行（Debian/Ubuntu）：

```bash
sudo adduser --disabled-password --gecos "SHE runtime" she
sudo passwd she
```

RHEL / Fedora / Rocky 等发行版：

```bash
sudo useradd -m -s /bin/bash she
sudo passwd she
```

### 2.2 配置 SSH 登录

推荐在局域网客户端用 `ssh-copy-id` 写入公钥：

```bash
ssh-copy-id she@192.168.1.10
```

也可以由管理员复制已有管理员的公钥：

```bash
sudo mkdir -p /home/she/.ssh
sudo cp /home/YOUR_ADMIN/.ssh/authorized_keys /home/she/.ssh/authorized_keys
sudo chown -R she:she /home/she/.ssh
sudo chmod 700 /home/she/.ssh
sudo chmod 600 /home/she/.ssh/authorized_keys
```

验证：

```bash
ssh she@192.168.1.10
whoami
id
```

预期 `whoami` 为 `she`，不是 `root`。

### 2.3 不授予 SHE 用户 sudo

`she` 只负责运行用户级服务。确认它没有通用 sudo 权限：

```bash
sudo -l -U she
```

如果输出包含 `(ALL : ALL) ALL`，请移除该用户的 sudo 权限；后文需要管理员权限的步骤由 `admin` 执行。

---

## 3. 安装基础工具与 Node.js

### 3.1 基础工具

由管理员安装：

```bash
sudo apt-get update
sudo apt-get install -y curl tar xz-utils ca-certificates git tmux
```

`tmux` 是可选的，用于首次安装和临时常驻；如果准备直接使用 systemd user service，可以跳过。`xz-utils` 用于解压 Node 官方 `tar.xz` 包，`git` 用于方式 B 或源码开发。

### 3.2 安装 Node.js

SHE 要求 Node.js `^22.19.0 || >=24.0.0`。推荐以 `she` 用户安装到用户目录，避免 `sudo npm -g` 和系统目录污染。

> 如果访问 `raw.githubusercontent.com` 被重置（例如 `curl: (35) Connection reset by peer`），不要使用 nvm 在线安装脚本。下面提供方式 A（直接二进制）和方式 B（Gitee 克隆 nvm）两种方法，二选一即可。

#### 方式 A：直接安装 Node 二进制（默认推荐）

以 `she` 用户登录后执行：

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

默认从 npmmirror 下载，失败时自动回退到 `nodejs.org`。也可以先显式指定其他镜像再执行上面的脚本：

```bash
export SHE_NODE_MIRROR=https://npmmirror.com/mirrors/node/latest-v24.x
```

#### 方式 B：通过 Gitee 克隆 nvm（镜像不稳定时）

如果方式 A 的下载镜像偶尔不稳定，可直接从 Gitee 克隆 nvm 本体，绕过 `raw.githubusercontent.com` 上的安装脚本。以 `she` 用户执行：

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

`NVM_NODEJS_ORG_MIRROR` 让 nvm 通过 npmmirror 下载 Node，而不是直连 `nodejs.org`。`command -v node` 应指向 `$HOME/.nvm/versions/node/v24.../bin/node`。

#### 版本确认

无论使用方式 A 还是 B，最后都执行：

```bash
node -e "const v=process.versions.node.split('.').map(Number); process.exit(v[0]>=24 || (v[0]===22 && v[1]>=19) ? 0 : 1)" && echo "node ok"
```

方式 A 不需要 git；方式 B 和源码开发需要 git。

---

## 4. 安装并初始化 rootless Docker（可选）

Docker 不是 SHE core 的启动硬依赖：没有 Docker 时 companion、control-plane、Tasks 和直接 workspace 模式仍可使用，但 Sandbox、Agent Migration 和容器化 Agent Runtime 需要 Docker。

SHE 的原则是：

- 默认并推荐 **rootless Docker**；
- 不执行 `sudo`，不自动安装 Docker，不自动初始化 rootless daemon；
- **不要把 `she` 用户加入 root Docker 的 `docker` 组**。该组通常可控制 root Docker daemon，权限可能等价于 root。

### 4.1 管理员安装 Docker 包与 rootless 依赖

Ubuntu：

```bash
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

Debian 将仓库中的 `ubuntu` 替换为 `debian`，仓库行使用 `$VERSION_CODENAME`。Fedora/Arch 及国内镜像源方案见 [docs/DOCKER-INSTALL.md](DOCKER-INSTALL.md)。

如果服务器只使用 rootless Docker，可选禁用系统 root daemon，避免误连 root Docker：

```bash
sudo systemctl disable --now docker.service docker.socket
```

如果服务器上已有其他业务依赖 root Docker，则跳过这一步。

### 4.2 检查 subordinate UID/GID

rootless Docker 通过 user namespace 把容器内 UID/GID 映射到当前用户拥有的 subordinate UID/GID 范围。以 `she` 用户执行：

```bash
grep -E "^$USER:" /etc/subuid /etc/subgid
```

如果看到类似输出，则无需修改：

```text
/etc/subuid:she:100000:65536
/etc/subgid:she:100000:65536
```

如果没有任何输出，由管理员追加范围：

```bash
sudo usermod --add-subuids 100000-165535 --add-subgids 100000-165535 she
```

然后 `she` 用户退出 SSH 并重新登录，使映射生效。

### 4.3 为 Sandbox 资源限制委派 cgroup 控制器

SHE 创建 Sandbox 时会传 `--cpus`、`--memory` 和 `--pids-limit`。Ubuntu/Debian 默认的 `user@.service` 只委派 `memory pids` 给普通用户，rootless Docker 因此无法应用 `--cpus`，会出现：

```text
docker: Error response from daemon: NanoCPUs can not be set,
as your kernel does not support CPU CFS scheduler or the cgroup is not mounted
```

这属于服务器上的 rootless Docker cgroup 配置问题，与远程打开 PWA 的 SSH 隧道无关。

管理员执行：

```bash
sudo mkdir -p /etc/systemd/system/user@.service.d
cat <<'EOF' | sudo tee /etc/systemd/system/user@.service.d/10-rootless-resources.conf >/dev/null
[Service]
Delegate=cpu cpuset io memory pids
EOF
sudo systemctl daemon-reload
```

重启服务器，或退出 `she` 的全部会话后由管理员执行：

```bash
sudo systemctl restart "user@$(id -u she).service"
```

重新登录 `she` 并验证：

```bash
stat -fc %T /sys/fs/cgroup
# 期望：cgroup2fs

cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers
# 期望包含：cpuset cpu io memory pids

docker info --format '{{json .Warnings}}'
# 不应包含 No cpu cfs quota support / No cpu cfs period support / No cpuset support
```

如果 `/sys/fs/cgroup` 不是 `cgroup2fs`，说明宿主机未启用 unified cgroup v2。rootless Docker 资源限制需要 cgroup v2；云主机/虚拟机可在内核启动参数加入 `systemd.unified_cgroup_hierarchy=1`，执行 `sudo update-grub` 并重启。若服务器是受管的 LXC/OpenVZ 容器，需宿主机提供 cgroup v2 委派，或改用 KVM/独立虚拟机。更完整的 cgroup 排查见 [docs/DOCKER-INSTALL.md](DOCKER-INSTALL.md) 3.4 节。

### 4.4 初始化用户级 rootless daemon

以 `she` 用户执行：

```bash
dockerd-rootless-setuptool.sh install
systemctl --user enable --now docker
docker context use rootless
```

如果 SSH 会话中 `systemctl --user` 报无法连接 user bus，先设置：

```bash
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
systemctl --user status
```

然后重试上面的 `systemctl --user enable --now docker`。

验证 rootless 模式与资源限制：

```bash
docker info --format '{{json .SecurityOptions}}'
docker info --format '{{json .Warnings}}'
docker run --rm --cpus 1 --memory 128m --pids-limit 64 hello-world
```

`SecurityOptions` 输出中应包含 `rootless`，例如：

```text
["name=seccomp,profile=builtin","name=rootless"]
```

`Warnings` 中不应出现 `No cpu cfs quota support`、`No cpu cfs period support` 或 `No cpuset support`。如果仍有这些警告，先确认 4.3 的 cgroup 委派已生效并已重启/重新登录。

### 4.5 开启 linger，保证退出 SSH 后继续运行

rootless Docker 是用户级 systemd 服务。默认情况下，最后一个登录会话退出后，用户级服务管理器可能停止，rootless Docker 和 companion 用户服务也会随之停止。

由管理员执行：

```bash
sudo loginctl enable-linger she
loginctl show-user she -p Linger
```

预期：

```text
Linger=yes
```

说明：

- linger 让 `user@<uid>.service` 在用户未登录时仍保持运行，并随系统启动；
- linger 不会把 rootless Docker 变成 root daemon；
- 手工在 SSH shell 中运行的 `start.sh` 仍可能随 SSH 退出而停止，需要配合 tmux 或 systemd user service。

### 4.6 常见问题

```bash
systemctl --user status docker
journalctl --user -u docker -n 100 --no-pager
docker context ls
docker context use rootless
```

- 如果 `docker info` 的 `SecurityOptions` 没有 `rootless`，说明 CLI 可能仍连着其他 context 或 root daemon；
- 如果 `docker info --format '{{json .Warnings}}'` 包含 `No cpu cfs quota support` 或 `No cpuset support`，rootless Docker 无法应用 `--cpus`，创建 Sandbox 会报 `NanoCPUs can not be set`；按 4.3 配置 systemd cgroup 委派并重启；
- 如果 `systemctl --user` 不可用，确认已安装 `dbus-user-session`，并检查 `XDG_RUNTIME_DIR`；
- Ubuntu 24.04+ 的 AppArmor 非特权 user namespace 限制、Debian 的 `kernel.unprivileged_userns_clone` 等内核策略可能导致 rootless daemon 启动失败，按 Docker 官方 rootless 文档检查对应 sysctl/AppArmor 配置：<https://docs.docker.com/engine/security/rootless/>；
- 不要通过加入 `docker` 组绕过问题。

---

## 5. 安装 SHE companion（App Shell）

### 5.1 稳定通道安装

以 `she` 用户执行：

```bash
mkdir -p "$HOME/Applications/SHE"
cd "$HOME/Applications/SHE"
curl -fsSLO https://pancong0711.github.io/she/start.sh
chmod +x start.sh
```

为避免 SSH 断开导致首次安装中断，建议在 tmux 中启动：

```bash
tmux new -s she
cd "$HOME/Applications/SHE"
SHE_HOME="$HOME/Applications/SHE" SHE_NO_BROWSER=1 bash start.sh
```

安装完成后，`start.sh` 会通过稳定 launcher 启动 companion，并保持在前台运行。可先按 `Ctrl-b` 再按 `d` 暂时退出 tmux 会话。

### 5.2 dev 通道安装（仅测试）

测试机需要 dev 通道时：

```bash
SHE_HOME="$HOME/Applications/SHE" \
SHE_NO_BROWSER=1 \
SHE_UPDATE_CHANNEL=dev \
SHE_COMPANION_MANIFEST_URL=https://pancong0711.github.io/she/dev/companion-release-manifest.json \
SHE_CORE_MANIFEST_URL=https://pancong0711.github.io/she/dev/core-release-manifest.json \
bash start.sh
```

不要在生产/长期环境使用 dev 通道。

### 5.3 验证安装

另开一个 SSH 会话，以 `she` 用户执行：

```bash
curl -fsS http://127.0.0.1:8787/api/health
ss -ltnp | grep ':8787'
```

预期监听地址是 `127.0.0.1:8787`，不是 `0.0.0.0:8787`：

```text
LISTEN 0 511 127.0.0.1:8787 0.0.0.0:*
```

安装后的主要路径：

```text
$HOME/Applications/SHE/app/          # companion / 内置 PWA
$HOME/Applications/SHE/bin/she       # 日常启动命令
$HOME/Applications/SHE/bin/she-companion
$HOME/Applications/SHE/core/         # Core bundle
$HOME/Applications/SHE/config/       # 配置与 token
$HOME/Applications/SHE/state/        # SQLite、broker registry/audit
$HOME/Applications/SHE/workspaces/
```

此时还没有安装 Core。继续下一节，通过 SSH 隧道打开 PWA 后在页面内安装 Core。

---

## 6. 局域网通过 SSH 打开 PWA

### 6.1 推荐方式：每台客户端各自建立本地隧道

在需要访问 PWA 的局域网电脑上执行（不是在服务器上）：

```bash
ssh -N -L 8787:127.0.0.1:8787 she@192.168.1.10
```

- `-N`：只建立端口转发，不执行远程命令；
- `-L 8787:127.0.0.1:8787`：把客户端本机 `127.0.0.1:8787` 转发到服务器的 `127.0.0.1:8787`；
- 保持这个终端窗口打开。

然后在客户端浏览器打开：

```text
http://127.0.0.1:8787
```

这种方式下：

- 浏览器访问的是本机 `127.0.0.1:8787`，属于安全上下文，**PWA 安装、manifest 和 Service Worker 都可正常工作**；
- 浏览器与 companion 同源，Origin 为 `http://127.0.0.1:8787`，已包含在 companion 默认允许列表中，不需要额外配置 `SHE_ALLOWED_ORIGINS`；
- 客户端与服务器之间由 SSH 加密，服务器不需要在局域网暴露 8787 端口。

如果希望 SSH 在后台运行，可使用：

```bash
ssh -fN -L 8787:127.0.0.1:8787 she@192.168.1.10
```

> 如果这台客户端此前已在本机运行过 SHE 并打开过 `http://127.0.0.1:8787`，浏览器会把本地实例和服务器实例视为同一个 Origin，可能混用 Service Worker 与本地存储。此时即使 8787 未被占用，也建议改用下一节的本机 18787 端口隧道，并为服务器 companion 配置 `SHE_ALLOWED_ORIGINS`。

### 6.2 多台客户端访问

每台局域网客户端都执行自己的本地隧道，且都使用本机 8787：

```bash
ssh -N -L 8787:127.0.0.1:8787 she@192.168.1.10
```

各客户端互不影响，也不需要修改服务器配置。

如果某台客户端本机 8787 已被占用，可改用本机端口 18787：

```bash
ssh -N -L 18787:127.0.0.1:8787 she@192.168.1.10
```

此时浏览器 Origin 变成 `http://127.0.0.1:18787`，服务器上的 companion 必须允许它。重启 companion 时设置：

```bash
SHE_ALLOWED_ORIGINS='http://127.0.0.1:18787,http://127.0.0.1:8787,http://localhost:8787' \
SHE_NO_BROWSER=1 \
SHE_HOME="$HOME/Applications/SHE" \
"$HOME/Applications/SHE/bin/she"
```

然后客户端打开：

```text
http://127.0.0.1:18787
```

`SHE_ALLOWED_ORIGINS` 使用逗号分隔，必须与浏览器地址栏的 `协议://主机:端口` 完全一致，不能带路径或末尾斜杠。修改后需要重启 companion 才生效。

### 6.3 可选：一台局域网网关机共享给多台设备

如果手机、平板等设备无法各自建立 SSH 隧道，可以在一台局域网网关机（假设 `192.168.1.50`）上建立共享转发：

```bash
ssh -N -g -L 0.0.0.0:18787:127.0.0.1:8787 she@192.168.1.10
```

`-g` 允许局域网其他设备连接网关机的 18787 端口。网关机防火墙需要放行局域网到 18787/TCP。

服务器上启动 companion 时允许网关 Origin：

```bash
SHE_ALLOWED_ORIGINS='http://192.168.1.50:18787,http://127.0.0.1:8787,http://localhost:8787' \
SHE_NO_BROWSER=1 \
SHE_HOME="$HOME/Applications/SHE" \
"$HOME/Applications/SHE/bin/she"
```

其他设备浏览器打开：

```text
http://192.168.1.50:18787
```

由于 `192.168.1.50` 不是 `localhost`，PWA 会进入远程模式，默认 Companion URL 仍是 `http://127.0.0.1:8787`。首次打开后必须在 **Setup / Settings → Companion URL** 中改为：

```text
http://192.168.1.50:18787
```

使用限制：

- SSH 只加密“网关机 ↔ 服务器”这一段；网关机到其他局域网设备通常是明文 HTTP，只适合可信内网；
- `http://192.168.x.x` 不是浏览器安全上下文，通常无法安装 PWA 或注册 Service Worker，但页面功能仍可使用；
- 如需在局域网设备上获得完整 PWA 体验，优先使用每客户端 localhost 隧道，或在服务器前增加受信任 HTTPS 反向代理。

### 6.4 不建议直接暴露 companion

不要把 `127.0.0.1:8787`、SSH 网关端口或反向代理映射到公网，也不要在路由器上做公网端口转发。companion 具备安装/更新、代理模型凭据和操作 Docker 的能力，且没有内置用户登录；`x-she-local-action` 和 Origin 检查不是用户认证。

---

## 7. 首次打开 PWA 后的配置

通过 SSH 隧道打开 `http://127.0.0.1:8787` 后：

1. 进入 **Install & Doctor**；
2. 点击“安装 Core”（Core 会下载并启动 control-plane 与 broker）；
3. 在 **Dashboard** 确认 companion、control-plane、broker 状态；
4. 在 **Setup / Settings** 配置 Provider、模型凭据、Workspace；
5. 如已安装 rootless Docker，在 **Packages / Install & Doctor** 中确认 Docker 状态为 `ready-rootless`；
6. 需要 Sandbox 时，再安装 sandbox 镜像并按需配置 Agent recipe；
7. 测试机如使用 dev 通道，在 **Install & Doctor → 版本与更新** 中选择 dev；dev 仅用于测试。

SSH 本地 8787 隧道模式下，浏览器地址就是 `http://127.0.0.1:8787`，PWA 会自动使用当前同源地址，不需要手动修改 Companion URL。

---

## 8. 常驻运行：tmux 与 systemd user service

### 8.1 tmux（简单）

```bash
tmux new -s she
"$HOME/Applications/SHE/bin/she"
# 按 Ctrl-b 再按 d 放到后台
```

重新接入：

```bash
tmux attach -t she
```

注意：tmux 只解决“SSH 断开进程不退出”；服务器重启后仍需人工启动。长期运行建议 systemd user service + linger。

### 8.2 systemd user service（推荐）

Linux 上可先在 PWA **Settings → 登录自启动** 中启用，SHE 会写入并启用：

```text
~/.config/systemd/user/she-companion.service
```

并指向稳定 launcher。该 unit 是用户级服务，不请求 root，也不会创建系统级 service。

启用后确认 linger（前面 rootless Docker 步骤应已设置）：

```bash
loginctl show-user "$USER" -p Linger
# Linger=yes
```

PWA 自动生成的 unit 只包含基础 `SHE_HOME`、`SHE_PWA_PORT` 等变量。如果使用了自定义的 `SHE_ALLOWED_ORIGINS`、dev manifest URL 等环境变量，需要用 systemd drop-in 补上：

```bash
systemctl --user edit she-companion.service
```

在编辑器中写入：

```ini
[Service]
Environment="SHE_ALLOWED_ORIGINS=http://127.0.0.1:18787,http://127.0.0.1:8787,http://localhost:8787"
Environment="SHE_NO_BROWSER=1"
```

如果使用 dev 通道，再补：

```ini
Environment="SHE_UPDATE_CHANNEL=dev"
Environment="SHE_COMPANION_MANIFEST_URL=https://pancong0711.github.io/she/dev/companion-release-manifest.json"
Environment="SHE_CORE_MANIFEST_URL=https://pancong0711.github.io/she/dev/core-release-manifest.json"
```

保存后：

```bash
systemctl --user daemon-reload
systemctl --user enable --now she-companion.service
systemctl --user status she-companion.service
```

注意：

- 如果当前 tmux 中已经有一个 companion 在运行，先停止它再启动 user service，避免重复进程；
- 无论 Node 通过方式 A 安装到 `~/.local/share/node`，还是通过方式 B 由 nvm 管理，PWA 自动生成的 unit 都会把当前 Node 的绝对路径写入 `ExecStart`，通常可直接工作；手写 unit 时请使用 `command -v node` 得到的绝对路径，因为 systemd 不会加载 `~/.bashrc` 中的 PATH 设置；
- 查看日志：

```bash
journalctl --user -u she-companion -n 100 --no-pager
```

---

## 9. 安全清单

- 以普通用户 `she` 运行 SHE 和 rootless Docker，不使用 root；
- 不把 `she` 加入 root Docker 的 `docker` 组；
- 只通过 SSH 隧道、VPN 或受控内网访问 companion，不暴露公网；
- SSH 配置公钥登录后，由管理员关闭密码登录和 root 登录（例如 `PasswordAuthentication no`、`PermitRootLogin no`）；
- 使用防火墙限制可访问网关端口或反向代理的来源 IP；
- 不要把 `config/`、`state/`、token、API Key 提交到 Git 或同步到不可信目录；
- `SHE_ALLOWED_ORIGINS` 只填写确实需要的浏览器 Origin，不要使用通配符；
- 定期备份 `$SHE_HOME/config`、`$SHE_HOME/state` 和 `$SHE_HOME/workspaces` 中的重要数据。

---

## 10. 排查速查

| 现象 | 检查 |
|---|---|
| 浏览器打不开 `http://127.0.0.1:8787` | 客户端隧道是否仍在运行；服务器上 `curl -fsS http://127.0.0.1:8787/api/health` 是否成功 |
| API 返回 `403 origin is not allowed` | 浏览器当前 Origin 是否精确加入 `SHE_ALLOWED_ORIGINS`；修改后是否重启 companion |
| PWA 显示 companion 离线 | 当前页面是否为 `http://127.0.0.1:8787`；通过局域网 IP 访问时是否正确设置 Companion URL |
| 退出 SSH 后服务停止 | 是否使用 tmux/systemd user service；`loginctl show-user "$USER" -p Linger` 是否为 `yes` |
| `systemctl --user` 无法连接 | 执行 `export XDG_RUNTIME_DIR="/run/user/$(id -u)"`；确认 `dbus-user-session` 已安装 |
| `docker info` 不含 `rootless` | `docker context ls` / `docker context use rootless`；检查 `systemctl --user status docker` |
| 创建 Sandbox 报 `NanoCPUs can not be set` | 4.3 的 cgroup 委派未生效或宿主机不是 cgroup v2；检查 `docker info --format '{{json .Warnings}}'` 与 `cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers` |
| rootless Docker 启动失败 | `journalctl --user -u docker -n 100 --no-pager`；检查 `/etc/subuid`、`/etc/subgid` 和系统 userns 策略 |
| 安装/更新下载失败 | 服务器是否可访问 `pancong0711.github.io` 与 `github.com`；检查代理和 DNS |
| 局域网 IP 下没有“安装 PWA”入口 | 浏览器要求 HTTPS 或 localhost 安全上下文；改用每客户端 SSH localhost 隧道或 HTTPS 反向代理 |
| PWA 页面能打开但任务/Agent 不可用 | 是否已在 Install & Doctor 安装 Core；Provider/模型/Workspace 是否已配置；rootless Docker 是否 ready |

---

## 11. 更新与卸载

- App Shell / companion：由 supervisor 启动时自动检查更新，或在 PWA **Install & Doctor → 版本与更新** 中手动更新；
- Core：在 PWA 中单独安装/更新，保留回滚和版本目录；
- 日常启动命令：`$HOME/Applications/SHE/bin/she`；
- 卸载、清理数据目录、自启动文件和 Docker sandbox 的完整步骤见 [docs/STORAGE-AND-UNINSTALL.md](STORAGE-AND-UNINSTALL.md)。
