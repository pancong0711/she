# Rootless Docker 安装方法（由用户本人执行）

> 状态：v2（rootless-first）
> 代码：`apps/companion/docker-install.mjs`
> 原则：SHE 不执行 sudo、不请求 root、不自动安装 Docker。
> 服务器从创建普通用户、安装 Node.js/rootless Docker 到通过 SSH 打开 PWA 的完整流程见 [SERVER-LAN-DEPLOYMENT.md](SERVER-LAN-DEPLOYMENT.md)。

## 1. 结论

推荐并默认展示 **rootless Docker**。

不要把当前用户加入 root Docker 组：

```bash
# 不推荐
sudo usermod -aG docker "$USER"
```

`docker` 组通常可以控制 root Docker daemon，权限可能等价于 root。SHE 不会把这种配置宣称为安全隔离。

## 2. Docker 与 Core 的关系

没有 Docker 时：

- companion 可以启动；
- core/control-plane 可以启动；
- Tasks、Chat worker 直接 workspace 模式可用；
- broker 为 degraded；
- Sandbox、Agent Migration 不可用。

Docker 是 sandbox/broker 容器能力依赖，不是 core 启动硬依赖。

## 2.1 subordinate UID/GID 是什么

Linux 容器里可能有多个用户：

```text
root
daemon
www-data
...
```

rootless Docker 不能真的在宿主机上使用 root，而是通过 **user namespace** 把这些容器内 UID/GID 映射到当前普通用户拥有的一段“备用 UID/GID”上。

这段备用范围就是 subordinate UID/GID：

```text
/etc/subuid: user:100000:65536
/etc/subgid: user:100000:65536
```

含义：

- `user`：宿主用户名；
- `100000`：范围起点；
- `65536`：可用 ID 数量。

它们不是普通登录用户，也不会出现在 `who` 中；只是 user namespace 的映射池。`newuidmap` / `newgidmap`（来自 `uidmap` 包）负责安全地建立映射。

### Ubuntu 是否已经自动配置

很多 Ubuntu 系统在创建用户时已经自动分配了 subordinate UID/GID。先检查：

```bash
grep -E "^$USER:" /etc/subuid /etc/subgid
```

如果看到类似：

```text
/etc/subuid:user:100000:65536
/etc/subgid:user:100000:65536
```

就**不需要**再执行 `usermod --add-subuids`。

只有没有输出时才执行：

```bash
sudo usermod --add-subuids 100000-165535 --add-subgids 100000-165535 "$USER"
```

然后退出并重新登录。

所以“管理员直接安装 Docker”在两种情况下不同：

- root Docker：daemon 以 root 运行，不需要 subordinate UID/GID，但用户要么使用 sudo，要么加入 docker 组；
- rootless Docker：daemon 以普通用户运行，需要 user namespace/subuid/subgid，很多 Ubuntu 已自动配置，所以用户通常“感觉不到”这一步。

## 3. Ubuntu/Debian：通过 apt 安装 rootless Docker

推荐使用 Docker 官方 apt 仓库安装 `docker-ce-rootless-extras`，而不是必须使用 `curl | sh`。

### 3.1 添加 Docker 官方 apt 仓库

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
```

Debian 将 `ubuntu` 替换为 `debian`，仓库行使用 `$VERSION_CODENAME`。

### 3.2 安装 rootless 包

```bash
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin docker-ce-rootless-extras uidmap dbus-user-session fuse-overlayfs slirp4netns
```

- `docker-ce-rootless-extras` 是 Docker 官方 rootless 支持包；
- `uidmap` 提供 `newuidmap` / `newgidmap`；
- `slirp4netns` 和 `fuse-overlayfs` 提供 rootless 网络和文件系统支持；
- 不需要把用户加入 `docker` 组。

如果只想使用 rootless Docker，可选禁用系统 root daemon：

```bash
sudo systemctl disable --now docker.service docker.socket
```

已有 root Docker 用途时跳过这一步。

### 3.3 检查 subuid/subgid 是否已存在

```bash
grep -E "^$USER:" /etc/subuid /etc/subgid
```

Ubuntu 新用户通常已经自动拥有类似：

```text
/etc/subuid:user:100000:65536
/etc/subgid:user:100000:65536
```

有输出就**不需要**手动配置。

只有没有输出时才执行：

```bash
sudo usermod --add-subuids 100000-165535 --add-subgids 100000-165535 "$USER"
```

然后退出并重新登录。该范围是 user namespace 的 UID/GID 映射池，不是 root 权限。

### 3.4 为 rootless 容器委派 cgroup 控制器（资源限制必需）

SHE 创建 Sandbox 时会向 Docker 传 `--cpus`、`--memory` 和 `--pids-limit`。rootless Docker 只有在 **cgroup v2 + systemd cgroup driver**，并且用户级 systemd 获得对应控制器委派时，才能应用这些限制。

Ubuntu/Debian 默认的 `user@.service` 通常只写 `Delegate=pids memory`。这种情况下 memory/PIDs 可用，但 CPU 控制器没有委派给普通用户，`docker info` 会出现：

```text
WARNING: No cpu cfs quota support
WARNING: No cpu cfs period support
WARNING: No cpu shares support
WARNING: No cpuset support
```

创建带 CPU 配额的 Sandbox 会直接失败：

```text
docker: Error response from daemon: NanoCPUs can not be set, as your kernel does not support CPU CFS scheduler or the cgroup is not mounted
```

先检查当前状态：

```bash
stat -fc %T /sys/fs/cgroup
# 期望输出：cgroup2fs

cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers
# 如果只有 memory pids，说明 cpu/cpuset/io 尚未委派

docker info --format '{{json .Warnings}}'
```

由管理员创建 systemd drop-in：

```bash
sudo mkdir -p /etc/systemd/system/user@.service.d
cat <<'EOF' | sudo tee /etc/systemd/system/user@.service.d/10-rootless-resources.conf >/dev/null
[Service]
Delegate=cpu cpuset io memory pids
EOF
sudo systemctl daemon-reload
```

然后让配置生效。可以直接重启服务器；也可以退出该用户所有会话后，由管理员执行：

```bash
sudo systemctl restart "user@$(id -u "$USER").service"
```

注意：重启 user manager 会终止该用户当前所有会话和用户级服务。执行前应先停止 SHE 等用户进程，执行完成后重新登录。

生效后以该用户再次检查：

```bash
cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers
# 期望包含：cpuset cpu io memory pids

docker info --format '{{json .Warnings}}'
# 不应再出现 No cpu cfs quota support / No cpu cfs period support / No cpuset support
```

如果 `stat -fc %T /sys/fs/cgroup` 不是 `cgroup2fs`，说明宿主机仍在用 cgroup v1 或混合层级。rootless Docker 的资源限制需要 unified cgroup v2：在云主机/虚拟机上可将 `systemd.unified_cgroup_hierarchy=1` 加入内核启动参数（例如 `/etc/default/grub` 的 `GRUB_CMDLINE_LINUX_DEFAULT`），执行 `sudo update-grub` 并重启。如果服务器本身是受管的 LXC/OpenVZ 容器，需要宿主机提供 cgroup v2 委派，或改用 KVM/独立虚拟机。

如果 cgroup v2 与 systemd 委派都已正常，但仍有 CFS 警告，检查内核是否启用 CFS bandwidth：

```bash
grep CONFIG_CFS_BANDWIDTH /boot/config-$(uname -r)
# 期望：CONFIG_CFS_BANDWIDTH=y
```

### 3.5 初始化用户级 rootless daemon

```bash
dockerd-rootless-setuptool.sh install
systemctl --user enable --now docker
docker context use rootless
docker info --format '{{json .SecurityOptions}}'
docker info --format '{{json .Warnings}}'
docker run --rm --cpus 1 --memory 128m --pids-limit 64 hello-world
```

`SecurityOptions` 输出应包含：

```text
rootless
```

`Warnings` 中不应包含 `No cpu cfs quota support`、`No cpu cfs period support` 或 `No cpuset support`。如果仍包含，说明 3.4 的 cgroup 委派尚未生效（没有重启/重新登录），或宿主机未启用 cgroup v2。

可选未登录运行：

```bash
sudo loginctl enable-linger "$USER"
```

需要管理员权限，SHE 不代你执行。

### 3.6 loginctl、linger 与无登录运行

> 更完整的服务常驻矩阵见 `docs/HEADLESS-PERSISTENCE.md`。

`systemctl --user` 管理的是**当前用户的 systemd user manager**，不是 root systemd。

rootless Docker 服务是用户级服务，默认行为是：

- 用户登录后，systemd --user 启动；
- rootless Docker 的 `docker.service` 启动；
- 用户最后一个会话退出后，user manager 可能被停止；
- rootless Docker 也随之停止。

`loginctl enable-linger` 的作用：

```text
让 user@<uid>.service 在用户没有登录会话时仍然运行，
并在系统启动时启动该用户的 user manager。
```

它**不是**把 Docker 变成 root daemon，只是让用户级服务管理器常驻。

远程/无桌面部署机建议：

```bash
systemctl --user enable --now docker
sudo loginctl enable-linger "$USER"
loginctl show-user "$USER" -p Linger
```

期望：

```text
Linger=yes
```

如果没有 linger：

- SSH 登录后 rootless Docker 可能可用；
- 退出 SSH/关闭会话后可能停止；
- 飞书 adapter/companion/core 若依赖本机 Docker 或用户服务，也可能中断。

还需要注意：

- `enable-linger` 只保证 user manager 常驻；
- 手动在 SSH shell 里运行的 `start.sh` 仍可能随 shell 会话结束而退出；
- 生产/远程部署应把 companion、core、Feishu adapter 配置成 user systemd services，或使用其他稳定 supervisor；
- SHE 的 Settings → 登录自启动可生成 systemd --user service；
- `enable-linger` 通常需要管理员/polkit 权限，但不会使 rootless Docker 以 root 运行。

禁用 linger：

```bash
sudo loginctl disable-linger "$USER"
```

## 4. Fedora / Arch

Fedora 依赖：

```bash
sudo dnf install -y shadow-utils fuse-overlayfs slirp4netns
```

Arch 依赖：

```bash
sudo pacman -S --needed uidmap fuse-overlayfs slirp4netns
```

随后同样使用 Docker 官方 rootless 安装脚本和 `dockerd-rootless-setuptool.sh`。

## 5. macOS / Windows

使用 Docker Desktop：

- macOS：Docker Desktop 使用 VM，不要求加入 root docker 组；
- Windows：Docker Desktop + WSL2 backend，不要求加入 root docker 组。

## 6. 验证

```bash
docker context use rootless
docker info --format '{{json .SecurityOptions}}'
```

输出应包含：

```text
rootless
```

## 7. Packages 页面

Docker 卡片会显示：

- 每一步命令；
- 该命令做什么；
- 是否需要管理员权限；
- 是否可选；
- 复制全部命令按钮；
- Docker 官方 rootless 文档链接。

命令只展示，不自动执行。


## 7.1 Packages 安装源下拉

Docker 卡片提供安装源下拉：

- Docker 官方源；
- 阿里云 Docker CE 镜像；
- 清华 TUNA Docker CE 镜像；
- 中科大 USTC Docker CE 镜像。

切换后步骤和复制命令会同步变化。

## 8. 国内网络备用镜像

如果 `download.docker.com` 出现：

```text
Connection reset by peer
```

可以使用 Docker CE 的国内镜像。

Packages 页面已内置以下备用方案：

- 阿里云 Docker CE 镜像；
- 清华 TUNA Docker CE 镜像；
- 中科大 USTC Docker CE 镜像。

只会替换 apt 仓库和 GPG 下载地址，仍然使用 Docker 官方签名密钥。请检查密钥指纹：

```text
9DC8 5822 9FC7 DD38 854A E2D8 8D81 803C 0EBF CD88
```

示例：阿里云 Ubuntu 镜像

```bash
sudo curl -fsSL https://mirrors.aliyun.com/docker-ce/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
gpg --show-keys --with-colons /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://mirrors.aliyun.com/docker-ce/linux/ubuntu $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}") stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin docker-ce-rootless-extras uidmap dbus-user-session fuse-overlayfs slirp4netns
```

注意：

- 镜像只解决 apt/GPG 下载问题；
- `docker pull` 拉取镜像仍可能受 Docker Hub 网络影响，需要单独配置 registry mirror；
- Packages → Sandbox 镜像与默认资源、Sandboxes 创建表单现在提供镜像源下拉，
  可直接选择官方源或第三方 Docker Hub 镜像代理；该选项重写的是镜像引用，
  不修改 apt 源或 Docker daemon 配置；
- 不要为了绕过下载问题加入 root docker 组；
- 镜像源不可信时，必须通过官方密钥指纹校验确认。

### 9.1 `NanoCPUs can not be set`

完整报错类似：

```text
docker run failed: ... docker: Error response from daemon: NanoCPUs can not be set,
as your kernel does not support CPU CFS scheduler or the cgroup is not mounted.
```

这是 rootless Docker 无法应用 `--cpus`，不是 PWA、SSH 隧道或 broker 的问题。常见原因：

1. Ubuntu/Debian 默认 `user@.service` 只委派 `memory pids`，没有 `cpu`：按 3.4 配置 `docker info --format '{{json .Warnings}}'` 检查并配置 drop-in；
2. 宿主机不在 cgroup v2：检查 `stat -fc %T /sys/fs/cgroup` 是否为 `cgroup2fs`；
3. 内核未启用 `CONFIG_CFS_BANDWIDTH`：检查 `/boot/config-$(uname -r)`。

配置并重启后，用下面的命令确认 CPU、Memory、PIDs 限制实际可用：

```bash
docker info --format '{{json .Warnings}}'
docker run --rm --cpus 1 --memory 128m --pids-limit 64 hello-world
```
