<script setup lang="ts">
import { COMPANION_BUNDLE_URL, COMPANION_INSTALLER_URL, COMPANION_MANIFEST_URL, COMPANION_MIN_VERSION, COMPANION_RELEASE_URL, PWA_BUILD_VERSION, REPO_URL } from '../api'

defineProps<{
  companionVersion?: string
  controlVersion?: string
  brokerVersion?: string
}>()
</script>

<template>
  <div class="help-page">
    <article class="card help-hero">
      <p class="eyebrow">SHE HELP</p>
      <h2>这个页面是什么？</h2>
      <p>
        SHE 是 local-first 的 agent control plane。GitHub Pages 上的 PWA 只是可视化界面；
        真正的 control plane、sandbox broker、agent runtime 和 Docker 运行在用户自己的电脑上。
        浏览器通过本机 <code>127.0.0.1</code> 上的 <strong>companion</strong> 连接这些本地服务。
      </p>
      <div class="version-row">
        <span>PWA</span><b>{{ PWA_BUILD_VERSION }}</b>
        <span>Companion</span><b>{{ companionVersion ?? 'offline' }}</b>
        <span>最低 Companion</span><b>{{ COMPANION_MIN_VERSION }}</b>
        <span>Control plane</span><b>{{ controlVersion ?? 'offline' }}</b>
        <span>Broker</span><b>{{ brokerVersion ?? 'offline' }}</b>
      </div>
    </article>

    <article class="card">
      <h2>PWA、CLI 与 API 的关系</h2>
      <p>
        PWA 不是 CLI 的界面壳。PWA 和 CLI 都是 SHE control-plane 的客户端：
        PWA 通过本机 companion 的 HTTP API 访问 control-plane；CLI 通过 Unix socket 直接访问同一套 control-plane API。
        两者共享同一份 Topic、Task、Team、Grant、Agent 和审计状态，不存在第二套业务实现。
      </p>
      <ul>
        <li>PWA：owner 管理面，适合查看状态、配置、审批和团队工作台。</li>
        <li>CLI：适合自动化、脚本和 AI 代理调用；支持 <code>--json</code> 机器可读输出。</li>
        <li>Control-plane：唯一业务状态机、持久化、授权和审计 owner。</li>
        <li>Companion：本机进程与 HTTP 代理，不替 PWA 做 Agent/Team 路由决策。</li>
      </ul>
    </article>

    <article class="card">
      <h2>Owner、User 与 Connector</h2>
      <p>
        Bot 是渠道，不是 Owner。Connector 的 App ID / Secret 只证明 Connector 由谁配置，
        不证明当前消息发送者的身份。Owner 是 Connector 中配置的
        <code>ownerPlatformUserId</code> 对应的平台用户。
      </p>
      <ul>
        <li>Owner Connector：只服务一个 owner，绑定该 bot 的 Entry Agent（入口 Agent）；入口 Agent 只要求 canBeEntry，不自动成为 Team Coordinator。其他平台用户会被拒绝。</li>
        <li>User Connector：服务固定访问名单或显式 open 的 user，固定绑定 Direct Worker Agent；有效能力必须 `canCoordinate=false`，Team 工具可以是 none 或 worker readonly。</li>
        <li>一个 bot/app 对应一个 Connector；Owner 与 user 不应混在同一个 Bot 上。旧版共享模式只保留已有配置兼容，不再允许新建。</li>
        <li>User Connector 的 Direct Worker 可以启用 worker Team 工具：回复 Coordinator、读取自己的消息和任务，但不能联系其他 Worker；`teamToolsPolicy=coordinator` 只表示具备“可被选为 Coordinator”的能力上限，不等于当前角色，且 User Connector 仍拒绝绑定具备协调能力的 Agent。</li>
        <li>Sandbox 创建不再选择静态 <code>agentRole</code>；<code>teamToolsPolicy</code>（none / worker / coordinator）是唯一的 Team 能力配置。当前 Coordinator 由每个 TeamGroup 的单一 <code>coordinatorAgentId</code> 决定，其他成员一律按 Worker 处理。</li>
        <li>User 不能切换 Agent、不能查看整个 Team、不能切换模型、不能向其他 Agent 分发任务。</li>
        <li>User-origin 的升级请求通过 <code>team_escalate_to_coordinator</code> 生成 <code>user.escalation</code>，在 Team 消息与审计中标记为需要 Owner 关注。</li>
        <li><b>Team Coordinator</b> 是 TeamGroup 级唯一授权，只能在 Teams 页面设置，要求成员具备 <code>canCoordinate</code> 和完整 Team 工具；Gateway 只读展示。切换 Coordinator 会立即更新服务端权限，并让旧 Team 协作会话在下一次任务/消息投递时自动轮换为新会话；存在活跃任务或 turn 时阻止切换。Owner 通过 Gateway 使用 <code>/connect</code> 切换当前会话的 Entry Agent，不会修改 Team Coordinator。</li>
        <li>Teams 的 Agents tab 提供受控的 <b>快速创建 Sandbox Agent</b>：只选择受支持 recipe、名称、模型凭据与能力上限，SHE 自动创建独立 sandbox、加入 Team；首个 Coordinator-capable Agent 默认成为 Coordinator。一个 Agent 最多属于一个 TeamGroup；worker-only 成员存在时不会自动产生 Coordinator，页面会提示先创建或指定 Coordinator。</li>
        <li>普通小团队无需手工创建会话路由；只有需要按具体平台会话固定 Agent 时才使用“高级：会话入口路由”。</li>
      </ul>
    </article>

    <article class="card">
      <h2>两种使用模式</h2>
      <div class="help-grid">
        <div>
          <h3>GitHub Pages + companion</h3>
          <p class="muted">
            打开 <code>https://pancong0711.github.io/she/</code>，在 Install &amp; Doctor 中启动并连接
            本机 companion。适合安装到桌面、远程查看和引导首次安装。
          </p>
        </div>
        <div>
          <h3>本地同源模式（推荐）</h3>
          <p class="muted">
            启动 companion 后直接打开 <code>http://127.0.0.1:8787</code>。
            页面与本地 API 同源，不需要跨域配置，稳定性最好。
          </p>
        </div>
      </div>
    </article>

    <article class="card">
      <h2>Install &amp; Doctor 能做什么</h2>
      <dl>
        <dt>环境检查</dt>
        <dd>检查当前用户、Node.js、pnpm、git、Docker、构建产物和 socket 状态。只读，不安装。</dd>
        <dt>用户级环境准备</dt>
        <dd>不请求 root，只在当前用户目录准备 pnpm 等无需管理员权限的组件；不会安装 Docker。若 Docker 缺失，job 仍可能成功，但 Sandbox / Agent Migration / broker 容器能力会标记为不可用，并显示安装指引。</dd>
        <dt>GitHub Pages 如何连接本地 Companion</dt>
        <dd>GitHub Pages 与本地 127.0.0.1 页面使用不同的浏览器 localStorage，但会连接同一个本地 companion API，因此数据一致。首次跨源访问时浏览器可能询问“本地网络设备”权限；允许后重新连接即可。SHE 对已知 GitHub Pages origin 开启 CORS 与 Private Network Access，并显示明确的连接诊断。</dd>
        <dt>Companion 生命周期</dt>
        <dd>Install & Doctor → 版本与更新显示 App Shell、Core、PWA 和 launcher 的版本与更新状态。首次运行一次启动脚本安装 launcher；之后在更新中心即可升级，不需要重新下载 start.sh。更新使用 SHA-256 校验，launcher 会在新进程启动失败时回滚到上一版本。</dd>
        <dt>Core 首次安装</dt>
        <dd>Companion 本身不含 Core。Core 未安装时，Dashboard、Install &amp; Doctor 和 Packages 会显示“安装 Core”按钮；首次安装后 control-plane 与 broker 才能启动。</dd>
        <dt>开发者工具</dt>
        <dd>“安装源码依赖 / 构建 PWA 前端 / 构建 TypeScript 包 / 运行测试”只在 SHE 源码仓库开发调试时使用；正常安装用户不需要执行。安装版 companion 不包含完整源码目录。</dd>
      </dl>
      <p class="muted">
        检查结果中的 <code>ok</code> 表示通过，<code>warn</code> 表示允许继续但功能可能降级，
        <code>fail</code> 表示安装会被阻断。
      </p>
    </article>

    <article class="card">
      <h2>Core 运行时与更新</h2>
      <p>
        PWA 的可视化壳可以长期稳定，core（control-plane + broker）通过版本化 bundle 更新。
        Install &amp; Doctor 会显示 current/previous 版本、supervisor 状态、control/broker
        reachability 和最近一次更新状态。
      </p>
      <ul>
        <li>更新前先下载 bundle，并校验 manifest 中的 SHA-256；</li>
        <li>下载到 staging，不覆盖正在运行的 core；</li>
        <li>停止旧 core，切换 current，启动新 core；</li>
        <li>检查 control-plane 和 broker health；</li>
        <li>失败自动切回 previous 并启动旧 core；</li>
        <li>全过程显示在实时日志面板。</li>
      </ul>
      <p class="muted">
        更新只写入当前用户目录；不执行 sudo，不请求 root。core 更新只接受受支持的 release manifest
        与 bundle 来源，并在安装前核对 SHA-256。
      </p>
    </article>

    <article class="card">
      <h2>Model Access 与 Provider Route</h2>
      <p>
        Model Access 把真实 provider API key 与 sandbox 隔离：secret 只保存在宿主用户目录
        （目录 0700、文件 0600，可选 <code>SHE_CREDENTIAL_ENCRYPTION_KEY</code> 加密），
        不会返回 PWA、写入 task/event/artifact，也不会进入 sandbox。
      </p>
      <ul>
        <li><b>Credential ID</b> 是唯一凭据 / Provider Route 主键；<b>Provider</b> 只是可重复的来源标签，不决定协议。</li>
        <li>先选<b>接口类型</b>，再选 Base URL 预设；保存到 Route 的实际字段是 <code>apiProtocols</code> 与 <code>authMode</code>。</li>
        <li>OpenAI Chat / Responses 通常共用同一个 Base URL，区别是 <code>/chat/completions</code> 与 <code>/responses</code>；Anthropic Messages 填到 <code>/anthropic</code>，Claude Code 会追加 <code>/v1/messages</code>。不要填完整接口路径。</li>
        <li>Claude Code 需要 <code>anthropic-messages</code>；Codex 客户端使用 <code>openai-responses</code>（Chat-only 路由会由宿主代理适配为 <code>/responses</code>）；OpenCode、dsh、Kimi、MCode、Qwen 等 OpenAI-compatible harness 使用 <code>openai-chat</code>。无法直通或适配的协议会在创建/分配前被拒绝。</li>
        <li>Anthropic 官方与千问AI平台默认 <code>x-api-key</code>；OpenAI 兼容端点和 GLM/Z.AI Anthropic 预设通常使用 <code>authorization: Bearer</code>。宿主代理在转发前按 Route 的认证模式注入真实 secret。</li>
        <li>OpenCode Go 的 <code>x-opencode-session</code> 由 SHE 自动生成；手动输入的 Base URL 可保存为仅本机浏览器可见的非 secret 预设。</li>
        <li>“更新 Secret”只替换密钥，不会清空 Base URL、接口协议、模型目录或认证模式；“从上游刷新模型”按已选协议请求 <code>/models</code> 或 <code>/v1/models</code>，失败时可手动添加模型 ID。千问AI平台 <code>/apps/anthropic</code> 仅提供 <code>/v1/messages</code>，不提供模型列表端点，需要手动添加模型 ID。</li>
        <li>已分配的 API Key 在 sandbox 运行时不能直接删除；先停止并解绑，或改用其他 Key。所有破坏性操作都有确认提示。</li>
      </ul>
      <p class="muted small-note">
        sandbox 只拿到 per-route opaque capability；model-proxy sidecar 再把它替换为真实 key。
        宿主代理默认拒绝私网/回环/云元数据地址，且不跟随上游重定向。
      </p>
    </article>

    <article class="card">
      <h2>Companion 自身升级</h2>
      <p>
        companion 是稳定层，不由 core 更新流程替换。由安装版 launcher / supervisor 托管时，
        可以在 Install &amp; Doctor 的更新中心执行带 SHA-256 校验的页面内更新，新进程启动失败会自动回滚；
        非 supervised 模式（源码直跑）需要手动停止后使用新版安装器升级。
      </p>
      <p>
        安装器不请求 root、不安装 Node/Docker、不修改系统服务；旧版本目录可保留用于回滚。
      </p>
      <p>
        <a href="./start.bat" download>Windows start.bat（仅首次/恢复）</a> ·
        <a href="./start.command" download>macOS start.command</a> ·
        <a href="./start.sh" download>macOS/Linux start.sh（仅首次/恢复）</a>
      </p>
      <p>
        高级入口：
        <a :href="COMPANION_INSTALLER_URL" target="_blank" rel="noreferrer">安装脚本</a> ·
        <a :href="COMPANION_BUNDLE_URL" target="_blank" rel="noreferrer">Companion bundle</a> ·
        <a :href="COMPANION_MANIFEST_URL" target="_blank" rel="noreferrer">SHA/manifest</a> ·
        <a :href="COMPANION_RELEASE_URL" target="_blank" rel="noreferrer">Release</a>
      </p>
    </article>

    <article class="card policy-help">
      <h2>Root / sudo 策略</h2>
      <p>
        SHE 不执行 sudo，不请求 root，不保存 root 或 sudo 凭据。需要管理员权限的操作
        （例如安装系统 Docker、初始化 rootless Docker、修改 subuid/subgid、启用 linger、
        把用户加入 docker 组）只会在界面和文档中说明方法，由用户本人完成。
      </p>
      <p>
        SHE 自身、control plane、broker、agent 和 sandbox 数据都在当前普通用户下运行。
        如果 Docker 访问依赖 docker 组，界面会提示它可能是 root-equivalent，不会把它伪装成
        rootless 安全边界。
      </p>
    </article>

    <article class="card">
      <h2>Agent Migration</h2>
      <p>
        Agent Migration 页面扫描本机已知 AI agent 的进程元数据、cwd、监听端口和配置目录是否存在，
        不读取凭据内容，也不停止原进程。用户可以勾选服务，选择新建空 workspace 或复用原目录，
        并可把原目录只读挂载到 <code>/legacy</code>、把显式勾选的配置目录只读挂载到容器 home。
      </p>
      <p>
        计划会阻断根目录、用户 home 本身和受保护系统路径；执行时通过 broker 创建隔离 sandbox，
        原服务保持运行。镜像必须由用户确认包含对应 agent runtime；SHE 不会猜测安装命令。
      </p>

      <h2>Agent Chat 与 Worker</h2>
      <p>
        Chat 页面通过 control plane 的任务提交 API 入队任务（与 gateway 的 <code>/submit</code> 共享同一任务链路）。
        Settings → Agent Worker 中的“启用 core 任务 worker”是全局任务执行开关：关闭时所有任务
        （包括 sandbox Agent 和 Team Coordinator）都会保持 queued，不会执行。
      </p>
      <p>
        SHE 推荐在本机不安装 AI Agent，而是在 sandbox 内运行 Agent。带 <code>agentRuntime</code>
        的 sandbox Agent 由 control plane 路由到对应 sandbox runtime，不需要宿主 OpenCode。
        可选的 <code>host:opencode-default</code> 才需要配置 OpenCode URL、凭据文件和工作区。
        core 任务 worker 默认开启。
      </p>
      <p>
        Owner 可以通过已连接的飞书 / 钉钉 gateway 更新 SHE：飞书和钉钉都直接发送
        <code>/update</code>（独立 connector 直连 SHE 时不需要 <code>/she</code> 前缀）；
        还支持 <code>status</code>、<code>core</code>、<code>app</code> 子命令。
        更新在 companion 后台任务中执行，使用 SHA-256 校验与现有回滚路径；普通 user 无权触发。
      </p>
      <p>
        Gateway 帮助已分级：<code>/help</code> 按分类显示一级命令，<code>/help models</code> 等展开该分类的完整参数与说明。
        飞书和钉钉都直接使用 <code>/...</code> 命令；普通消息直接交给 SHE，不再需要 <code>/she</code> 前缀
        （<code>/she &lt;command&gt;</code> 仅保留为旧版兼容别名）。
        模型切换支持直接命令：<code>/model &lt;provider/model&gt;</code> 切换当前 Agent；
        Owner 使用 <code>/model &lt;agent-id&gt; &lt;provider/model&gt;</code> 设置 Team Agent 默认模型；
        <code>/model list</code> 查看 Team Agent 当前模型。
      </p>
      <p>
        为避免输入长 Agent ID，飞书可直接发送 <code>/model select</code>，或点击 <code>/model</code> 卡片上的
        “选择 Team Agent 模型”按钮，通过交互卡片按钮依次选择 Agent 和模型。当前钉钉 connector 是纯文本适配，
        不支持表单/卡片点击；如需钉钉勾选交互，需要 <code>feishu4dsh</code> 侧增加钉钉交互卡片支持并发布新 connector。
      </p>

      <h2>Sandbox 模型</h2>
      <ul>
        <li>所有 sandbox 数据位于当前用户可管理的 <code>$XDG_DATA_HOME/she/sandboxes</code>。</li>
        <li>broker 是唯一调用 Docker runtime 的组件，agent 不直接接触 Docker socket。</li>
        <li>每个 sandbox 有独立 scratch/inbox/outbox/home/cache/logs；scratch 不是用户项目 workspace。</li>
        <li>sandbox 默认是空容器：镜像决定使用什么 shell、Node/npm、git/curl 和 agent runtime。</li>
        <li>可在创建时选择 Agent recipe（以 Sandboxes 页面目录为准，包含 OpenCode、dsh ACP、Qwen Code 0、Kimi Code、MCode、Claude Code ACP、Codex ACP、Pi 等），或创建后在卡片中安装；安装写入可写的 <code>/home/agent/.local</code>。能路由到 Chat/Task 的 recipe 会携带 <code>agentRuntime</code> 并由 control plane 注册为 <code>sandbox:&lt;name&gt;:&lt;runtime&gt;</code>。</li>
        <li>长期项目要绑定 Workspaces 页面授权的目录；worker 可以只用 inbox/outbox，不必拥有项目 workspace。</li>
        <li>每个 sandbox 卡片有“执行命令”入口，由 broker 通过 docker exec 执行一次性命令，不是完整 PTY。</li>
        <li>CPUs 是 CPU 核数配额（1.5 = 1.5 核算力）；PIDs 是容器内最大进程/线程数。</li>
        <li>egress 使用 Docker bridge 仅出站访问，不发布入站端口；none 完全离线。</li>
        <li>没有 <code>agentRuntime</code> 的纯系统镜像，其 <code>agentId</code> 仅作模板元数据，不自动进入 Agent Registry；旧 sandbox 执行角色字段已弃用，不再在创建表单中展示。</li>
        <li>用户已配置好的 rootless Docker 可以被使用，但 SHE 不负责初始化 rootless。</li>
      </ul>
    </article>

    <article class="card">
      <h2>状态与页面说明</h2>
      <div class="support-table-wrap">
        <table class="support-table">
          <thead><tr><th>页面</th><th>当前能力</th></tr></thead>
        <tbody>
          <tr><td>Dashboard</td><td>control plane health、task/sandbox 计数、最近任务与 readiness 聚合。</td></tr>
          <tr><td>Chat</td><td>面向 Topic/AgentSession 的对话与任务执行，实时显示 agent 事件、工具状态和完成/失败。</td></tr>
          <tr><td>Topics</td><td>Topic、conversation binding、AgentSession 和默认 Agent 管理。</td></tr>
          <tr><td>History</td><td>Tasks 与 Events 合并视图；Task 是操作记录，Event 是底层持久事件。</td></tr>
          <tr><td>Schedules</td><td>cron/interval/once 任务调度、pause/resume/run-now 与运行历史。</td></tr>
          <tr><td>Teams</td><td>TeamGroup tab 工作台：概览 / Agents（含 Sandbox Agent 快捷创建）/ 能力 / 授权 / 任务 / 消息 / 审计；无 Coordinator 时显示未就绪提示。</td></tr>
          <tr><td>Approvals</td><td>permission / task_execution 审批列表、详情与决策；与长期 Grant 分离。</td></tr>
          <tr><td>Authorizations</td><td>长期授权中心：工具代批 ApprovalGrant、任务推进 TaskExecutionGrant、共享执行池 WorkerGrant。</td></tr>
          <tr><td>Results</td><td>已批准 Proposal 物化出的 WorkTask、执行进度与结果摘要。</td></tr>
          <tr><td>Agents</td><td>Agent registry、health、能力矩阵、模型、诊断与 enable/disable。</td></tr>
          <tr><td>Sandboxes</td><td>sandbox 创建、Agent recipe、资源、状态、执行命令、迁移与生命周期。</td></tr>
          <tr><td>Workspaces</td><td>叶子目录授权注册表；记录 read-only/read-write 意图，拒绝 root/home/系统路径；实际挂载由 broker 二次校验。</td></tr>
          <tr><td>Model Access</td><td>宿主 API key、Provider Route、model-proxy capability 与模型目录。</td></tr>
          <tr><td>Gateway</td><td>Connector 渠道配置、Owner/User Connector 类型、访问名单、Entry Agent、Direct Worker Agent、Team Coordinator 只读摘要、高级会话入口路由与进程状态。</td></tr>
          <tr><td>Install &amp; Doctor</td><td>companion/core/broker 状态、环境检查、安装、更新与回滚。</td></tr>
          <tr><td>Packages</td><td>Companion/Core/Node/pnpm/git/bash/curl/tar/SHA-256/Docker/OpenCode 依赖清单；显示用途、缺失影响、可复制安装方法和官方文档链接。</td></tr>
          <tr><td>Agent Migration</td><td>发现本机 AI agent，dry-run 规划并迁移到 sandbox；只读凭据目录挂载，原进程不动。</td></tr>
          <tr><td>Settings</td><td>companion URL、服务状态、worker/OpenCode/workspace 配置（密码仅保存路径）。</td></tr>
          <tr><td>Help</td><td>本页：概念、边界、操作说明和故障排查。</td></tr>
        </tbody>
        </table>
      </div>
    </article>

    <article class="card">
      <h2>常见问题</h2>
      <dl>
        <dt>“Companion offline”</dt>
        <dd>本机 companion 没启动或地址不对。在本机启动 <code>pnpm companion</code>，再在 Install &amp; Doctor 中连接。</dd>
        <dt>“Control plane offline” 但 companion online</dt>
        <dd>companion 进程正常，但 core/control-plane 还没启动。进入 Install &amp; Doctor → Update Center 检查构建产物和 core 状态。</dd>
        <dt>“Broker offline”</dt>
        <dd>sandbox broker 服务未启动或 socket 路径不一致；任务和设置页面仍可用，sandbox 功能降级。</dd>
        <dt>浏览器拒绝 localhost 连接</dt>
        <dd>确认 companion 正在运行，且页面是受支持的 origin；companion 只接受显式允许的浏览器来源。</dd>
        <dt>更新后页面像旧版</dt>
        <dd>service worker 可能缓存旧资源。强制刷新，或在 DevTools → Application → Service Workers 中 unregister 后重新加载。</dd>
        <dt>GitHub Pages 上变更加载失败或提示配对</dt>
        <dd>跨源 GitHub Pages 的变更请求需要安装配对令牌。本机同源页面可从 companion 自动读取；也可在本机 <code>SHE_HOME/config/pairing-token</code> 查看后，于 Settings → 安装配对令牌中保存。令牌只保存在当前浏览器 origin 的 localStorage，不会发送给第三方。</dd>
        <dt>Model Access 刷新模型失败</dt>
        <dd>先确认接口协议、Base URL 和认证头模式与供应商端点一致。Anthropic Messages 使用 <code>/v1/models</code> 并带 <code>anthropic-version</code>；OpenAI Chat/Responses 使用 <code>/models</code>。部分供应商不提供模型列表接口，此时可手动填写模型 ID。</dd>
        <dt>如何把飞书连接到 SHE？</dt>
        <dd>SHE App Shell 通过 gateway.v1 与外部 feishu4dsh gateway 协作。飞书 secret 只由 feishu4dsh 持有；内置 gateway 仅保留为 legacy 兼容模式，迁移完成后应停用。</dd>
        <dt>为什么新建 sandbox 里没有 agent？</dt>
        <dd>Sandbox 只消费镜像；运行期 rootfs 是只读的。现在可在创建时选择 Agent recipe，把固定版本安装到可写的 /home/agent/.local；也可以创建后用卡片内“安装 Agent”完成。生产环境仍推荐预构建并锁定 digest 的镜像。</dd>
        <dt>怎么进入 sandbox 执行命令？</dt>
        <dd>Sandboxes 卡片内点击“执行命令”，输入容器内 shell 命令。broker 通过 docker exec 执行，命令以 sh -lc 运行，并受 cwd、超时和输出大小限制。当前是一次性命令；完整交互式终端尚未实现。</dd>
        <dt>停止或删除 sandbox 会删除 workspace 吗？</dt>
        <dd>stop/restart 只停止或重启容器，不删除 sandbox 运行时数据。destroy 默认保留 sandbox 数据目录；只有显式 preserveData=false 才删除。用户项目 workspace 是单独授权的宿主机目录，与容器生命周期无关。</dd>
        <dt>升级 agent 版本需要重建 sandbox 吗？</dt>
        <dd>不需要。每个版本安装到 /home/agent/.agents/&lt;agent&gt;/&lt;version&gt;，当前版本链接到 /home/agent/.local/bin。可在同一 sandbox 安装新版本并重启对应进程；只有需要不同资源/网络/基础镜像时才建议新建 sandbox。</dd>
      </dl>
    </article>

    <article class="card">
      <h2>相关入口</h2>
      <p><a :href="REPO_URL" target="_blank" rel="noreferrer">GitHub 仓库</a></p>
      <p><a :href="`${REPO_URL}/blob/main/docs/COMPANION-CORE-CONTRACT.md`" target="_blank" rel="noreferrer">Companion ↔ Core 契约</a></p>
      <p><a :href="`${REPO_URL}/blob/main/docs/ENVIRONMENT-BOOTSTRAP.md`" target="_blank" rel="noreferrer">环境检查与安装边界</a></p>
      <p><a :href="`${REPO_URL}/blob/main/docs/MODEL-CREDENTIAL-PROXY.md`" target="_blank" rel="noreferrer">Model credential proxy 与 Provider Route</a></p>
      <p><a :href="`${REPO_URL}/blob/main/docs/SANDBOX-MODEL-PROXY-CONVERSION.md`" target="_blank" rel="noreferrer">Sandbox model-proxy 转换与分配</a></p>
      <p><a :href="`${REPO_URL}/blob/main/docs/AGENT-MIGRATION.md`" target="_blank" rel="noreferrer">AI Agent 发现与容器化迁移</a></p>
      <p><a :href="`${REPO_URL}/blob/main/docs/AGENT-RUNTIME-RECIPES.md`" target="_blank" rel="noreferrer">Agent Runtime Recipes（sandbox 自带 agent）</a></p>
      <p><a :href="`${REPO_URL}/blob/main/docs/SANDBOX-LIFECYCLE.md`" target="_blank" rel="noreferrer">Sandbox 生命周期、Agent 版本与 Workspace 关系</a></p>
      <p><a :href="`${REPO_URL}/blob/main/docs/GATEWAY.md`" target="_blank" rel="noreferrer">Gateway 与 feishu4dsh 安装/连接边界</a></p>
      <p><a :href="`${REPO_URL}/blob/main/docs/PLATFORM-SUPPORT.md`" target="_blank" rel="noreferrer">平台能力与支持矩阵</a></p>
      <p><a :href="`${REPO_URL}/blob/main/docs/20261213-说明-PWA信息架构与CLI-API边界.md`" target="_blank" rel="noreferrer">PWA 信息架构与 CLI/API 边界</a></p>
      <p><a :href="`${REPO_URL}/blob/main/docs/20261213-规划-Connector身份与OwnerUser网关权限.md`" target="_blank" rel="noreferrer">Connector 身份与 Owner/User 网关权限</a></p>
      <p><a :href="`${REPO_URL}/blob/main/docs/WORKSPACES.md`" target="_blank" rel="noreferrer">Workspace 授权与叶子目录策略</a></p>
      <p><a :href="`${REPO_URL}/blob/main/docs/ADR-0002-no-root-privilege-policy.md`" target="_blank" rel="noreferrer">无 root 权限策略</a></p>
    </article>
  </div>
</template>

<style scoped>
.help-page { display: grid; gap: 16px; max-width: 1100px; }
.help-hero { background: linear-gradient(135deg, #0c4a6e55, #0f172acc); }
.version-row { display: flex; flex-wrap: wrap; gap: 8px 16px; margin-top: 18px; color: #64748b; font-size: 12px; }
.version-row b { color: #bae6fd; }
.help-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.help-page h2 { font-size: 20px; }
.help-page h3 { margin: 0 0 8px; }
.help-page p, .help-page li, .help-page dd { color: #94a3b8; line-height: 1.7; }
.help-page dl { display: grid; gap: 10px; }
.help-page dt { color: #e2e8f0; font-weight: 700; }
.help-page dd { margin: 0; }
.help-page ul { padding-left: 20px; margin: 0; }
.help-page a { color: #38bdf8; }
.policy-help { border-color: #854d0e; background: #42200655; }
.policy-help p { color: #fde68a; }
@media (max-width: 860px) { .help-grid { grid-template-columns: 1fr; } }
</style>
