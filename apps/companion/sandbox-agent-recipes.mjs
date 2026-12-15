/** Reviewed, pinned agent runtime recipes for sandbox bootstrap and install. */

const NODE_FULL_IMAGE = 'node:24-bookworm'

function shellJoin(lines) {
  return ['sh', '-lc', ['set -eu', ...lines].join('\n')]
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

function installScript(recipe) {
  const allowScripts = recipe.allowScripts ?? [recipe.packageName]
  const npmEngineStrict = recipe.engineStrict === true ? 'NPM_CONFIG_ENGINE_STRICT=true ' : ''
  return [
    'export HOME=/home/agent',
    'export PATH="/home/agent/.local/bin:$PATH"',
    `export NPM_CONFIG_PREFIX=/home/agent/.agents/${recipe.id}/${recipe.version}`,
    'export NPM_CONFIG_REGISTRY="${NPM_CONFIG_REGISTRY:-https://registry.npmmirror.com/}"',
    'mkdir -p /home/agent/.local/bin /home/agent/.config /home/agent/.local/share /home/agent/.agents /cache/npm',
    `PREFIX=/home/agent/.agents/${recipe.id}/${recipe.version}`,
    'rm -rf "$PREFIX"',
    'mkdir -p "$PREFIX"',
    'ALLOW_SCRIPTS_ARG=""',
    'if npm install --help 2>/dev/null | grep -q -- "--allow-scripts"; then',
    `  ALLOW_SCRIPTS_ARG="--allow-scripts=${allowScripts.join(',')}"`,
    'fi',
    `${npmEngineStrict}npm install --global --prefix "$PREFIX" --no-fund --no-audit --loglevel=warn $ALLOW_SCRIPTS_ARG ${recipe.packageName}@${recipe.version}`,
    `ln -sfn "$PREFIX/bin/${recipe.binary}" /home/agent/.local/bin/${recipe.binary}`,
    `ln -sfn "$PREFIX" /home/agent/.agents/${recipe.id}/current`,
    'export PATH="$PREFIX/bin:$PATH"',
    `command -v ${recipe.binary}`,
  ]
}

function recipe(input) {
  const command = shellJoin(installScript(input))
  const check = shellJoin([
    'export HOME=/home/agent',
    'export PATH="/home/agent/.local/bin:$PATH"',
    `command -v ${input.binary}`,
  ])
  const bootstrapLines = [
    ...installScript(input),
    ...(input.runtime === undefined
      ? ['exec sleep infinity']
      : [
          `exec ${input.runtime.command.map(shellQuote).join(' ')}`,
        ]),
  ]
  const bootstrap = shellJoin(bootstrapLines)
  const capabilities = input.capabilities ?? {
    chatRoutable: input.runtime !== undefined,
    modelDiscovery: input.runtime?.kind === 'opencode',
    sessionResume: input.runtime !== undefined,
  }
  return {
    schema: 1,
    id: input.id,
    label: input.label,
    description: input.description,
    packageName: input.packageName,
    version: input.version,
    binary: input.binary,
    image: input.image ?? NODE_FULL_IMAGE,
    networkMode: input.networkMode ?? 'egress',
    ...(input.recommendedResources === undefined ? {} : { recommendedResources: input.recommendedResources }),
    requirements: input.requirements ?? ['Node.js in base image', 'network egress to npm registry'],
    notes: input.notes ?? [],
    runtimeStatus: input.runtimeStatus ?? (input.runtime === undefined ? 'install-only' : 'chat-routable'),
    capabilities,
    knownVersions: input.knownVersions ?? [input.version],
    install: { command, cwd: '/workspace', timeoutMs: input.timeoutMs ?? 300_000 },
    verify: { command: check, cwd: '/workspace', timeoutMs: 30_000 },
    bootstrap: { command: bootstrap, cwd: '/workspace', timeoutMs: input.timeoutMs ?? 300_000 },
    ...(input.runtime === undefined ? {} : {
      runtime: {
        kind: input.runtime.kind,
        ...(input.runtime.mode === undefined ? {} : { mode: input.runtime.mode }),
        ...(input.runtime.containerPort === undefined ? {} : { containerPort: input.runtime.containerPort }),
        ...(input.runtime.healthPath === undefined ? {} : { healthPath: input.runtime.healthPath }),
        command: input.runtime.command,
      },
    }),
    smoke: {
      command: [input.binary, ...(input.smokeArgs ?? ['--version'])],
      timeoutMs: input.smokeTimeoutMs ?? 30_000,
    },
    modelProxySupport: input.modelProxySupport ?? {
      mode: 'unsupported',
      detail: 'No reviewed model-proxy provider config writer for this agent yet.',
    },
    imageBuildNetwork: input.imageBuildNetwork ?? ['npm registry'],
    ...(input.imageBuildWarning === undefined ? {} : { imageBuildWarning: input.imageBuildWarning }),
    imageBuildMode: input.imageBuildMode ?? 'package',
    ...(input.imageBuildBaseImage === undefined ? {} : { imageBuildBaseImage: input.imageBuildBaseImage }),
    exampleCommand: input.exampleCommand,
    ...(input.allowScripts === undefined ? {} : { allowScripts: input.allowScripts }),
    ...(input.engineStrict === undefined ? {} : { engineStrict: input.engineStrict }),
  }
}

export const SANDBOX_AGENT_RECIPES = [
  recipe({
    id: 'opencode',
    label: 'OpenCode',
    description: 'OpenCode coding agent CLI；安装到 /home/agent/.local，不写入只读 rootfs。',
    packageName: '@opencode/cli',
    version: '2.4.2',
    binary: 'opencode',
    requirements: ['Node.js >= 20', '可用 npm registry', '若作为服务使用还需 OpenCode 配置'],
    notes: [
      '@opencode/cli 需要平台对应的 optional dependency；Linux x64/arm64 由 npm 自动选择。',
      '创建后会自动启动 opencode serve --service，并只在宿主 127.0.0.1 发布随机端口。',
      '模型 provider、API key 和 OpenCode 配置仍需在该 sandbox 的 /home/agent 中配置。',
    ],
    knownVersions: ['2.4.2', '2.3.2', '2.4.1', '2.4.0'],
    modelProxySupport: { mode: 'managed-config', detail: 'Writes providers.she-proxy with SHE_MODEL_PROXY_API_KEY.' },
    smokeArgs: ['--version'],
    runtime: {
      kind: 'opencode',
      mode: 'http',
      containerPort: 4096,
      healthPath: '/api/info',
      command: ['opencode', 'serve', '--service', '--hostname', '0.0.0.0', '--port', '4096'],
    },
    exampleCommand: 'opencode --version',
  }),
  recipe({
    id: 'dsh-acp',
    label: 'dsh ACP sidecar（Secretary/Worker 推荐）',
    description: 'DeepSeek Harness + SHE ACP runtime sidecar：长驻 session、流式 prompt、cancel/resume、模型发现、Team MCP 和宿主 model-proxy。',
    packageName: '@deepseek-ai/dsh',
    version: '0.3.0-rc.2',
    binary: 'dsh',
    image: 'she-dsh-acp-worker:0.1.0',
    networkMode: 'egress',
    requirements: ['Node.js ^24.22.3 || >=26.13.1', '可用 npm registry（构建 worker 镜像时）', 'model-proxy 模式需使用预装 ACP sidecar 的 worker 镜像'],
    recommendedResources: { cpus: 2, memoryMb: 4096, pids: 1024 },
    allowScripts: ['@deepseek-ai/dsh', '@deepseek-ai/dsh-subprocess-local', 'koffi', 'node-pty', 'protobufjs'],
    engineStrict: true,
    notes: [
      'SHE 通过 UDS/HTTP runtime 协议驱动 dsh ACP；这是推荐的 dsh runtime。',
      '长驻 dsh --profile acp 支持 session create/resume/close、prompt stream、cancel、permission、model discovery 和 Team MCP。',
      '镜像内置 SHE acp-minimal overlay（/opt/she/dsh-acp/acp-minimal.cordis.patch.yml）；如需最小工具面请直接选择 dsh-acp-minimal recipe，或设 SHE_DSH_PROFILE=acp-minimal（launcher 映射到 acp profile + overlay）。',
      'Team MCP 工具包括 team_context、team_list_members、team_send_message、team_delegate_task 等。',
      'model-proxy 模式会写入 headless/acp profile 的非 secret she-proxy provider（minimal 变体复用 acp profile），真实 API key 留在宿主。',
      '默认允许同一 sidecar 内 2 个不同 AgentSession 并行 prompt；可通过 SHE_DSH_MAX_CONCURRENT_PROMPTS 调整，设为 1 可回退串行。',
      'dsh 0.3.0 要求 Node.js ^24.22.3 || >=26.13.1；构建镜像时 Node 不满足会因 engine-strict 直接失败。',
    ],
    capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true, promptConcurrency: 2 },
    knownVersions: ['0.3.0-rc.2', '0.2.2-rc.5'],
    modelProxySupport: { mode: 'managed-config', detail: 'Merges dsh headless/acp cordis.patch.yml with provider she-proxy; the sandbox contains only the model-proxy placeholder, not the provider key.' },
    smokeArgs: ['--version'],
    runtime: {
      kind: 'dsh',
      mode: 'http',
      containerPort: 4103,
      healthPath: '/v1/health',
      command: ['she-dsh-acp-start'],
    },
    imageBuildMode: 'runtime-worker',
    imageBuildBaseImage: 'node:24-bookworm',
    imageBuildNetwork: ['npm registry'],
    timeoutMs: 900_000,
    exampleCommand: 'dsh --version',
  }),
  recipe({
    id: 'dsh-acp-minimal',
    label: 'dsh ACP minimal sidecar（精简工具面）',
    description: 'DeepSeek Harness + SHE acp-minimal overlay：模型可见原生工具收敛为持久 shell，保留宿主自动压缩与 SHE Team MCP。',
    packageName: '@deepseek-ai/dsh',
    version: '0.3.0-rc.2',
    binary: 'dsh',
    image: 'she-dsh-acp-minimal-worker:0.1.0',
    networkMode: 'egress',
    requirements: ['Node.js ^24.22.3 || >=26.13.1', '可用 npm registry（构建 worker 镜像时）', 'model-proxy 模式需使用预装 minimal ACP sidecar 的 worker 镜像'],
    recommendedResources: { cpus: 2, memoryMb: 4096, pids: 1024 },
    allowScripts: ['@deepseek-ai/dsh', '@deepseek-ai/dsh-subprocess-local', 'koffi', 'node-pty', 'protobufjs'],
    engineStrict: true,
    notes: [
      '与 dsh-acp 同源同协议，启动命令 she-dsh-acp-minimal-start：sidecar 默认以 minimal overlay 路由会话（dsh --profile acp --patch /opt/she/dsh-acp/acp-minimal.cordis.patch.yml），并支持显式 standard 会话。',
      '模型可见原生工具仅持久 bash（Windows 为 pwsh）；自动压缩保留；subagent/plan/todo/web/plugin-manager 等宿主模型面工具已关闭。',
      'Team MCP 仍由 sidecar 按 session token 注入，协作走 SHE TeamGroup；如要完全无注入可设 SHE_DSH_TEAM_TOOLS=0。',
      'model-proxy / 审批 / session resume / 并发能力与 dsh-acp 相同；镜像与 dsh-acp 共用 /opt/she/dsh-acp 运行时目录但独立镜像标签。',
    ],
    capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true, promptConcurrency: 2 },
    knownVersions: ['0.3.0-rc.2', '0.2.2-rc.5'],
    modelProxySupport: { mode: 'managed-config', detail: 'Same dsh model-proxy writer as dsh-acp (profiles/acp/cordis.patch.yml); the minimal overlay does not alter llm-pi-ai or provider configuration.' },
    smokeArgs: ['--version'],
    runtime: {
      kind: 'dsh',
      mode: 'http',
      containerPort: 4103,
      healthPath: '/v1/health',
      command: ['she-dsh-acp-minimal-start'],
    },
    imageBuildMode: 'runtime-worker',
    imageBuildBaseImage: 'node:24-bookworm',
    imageBuildNetwork: ['npm registry'],
    timeoutMs: 900_000,
    exampleCommand: 'dsh --version',
  }),
  recipe({
    id: 'dsh',
    label: 'dsh（headless command 兼容）',
    description: 'DeepSeek Harness CLI headless one-shot；仅保留给旧的 command runtime 兼容。',
    packageName: '@deepseek-ai/dsh',
    version: '0.3.0-rc.2',
    binary: 'dsh',
    requirements: ['Node.js ^24.22.3 || >=26.13.1', '可用 npm registry', 'headless profile 首次使用自动初始化'],
    recommendedResources: { cpus: 2, memoryMb: 4096, pids: 1024 },
    allowScripts: ['@deepseek-ai/dsh', '@deepseek-ai/dsh-subprocess-local', 'koffi', 'node-pty', 'protobufjs'],
    engineStrict: true,
    notes: [
      'dsh 是 profile/plugin CLI；headless profile 首次使用会自动初始化。',
      'SHE model-proxy 模式会以 YAML merge 方式只追加 llm-pi-ai.providers.she-proxy 和缺失的 agent-default-model，保留用户其他 provider。',
      'SHE 使用 `dsh --profile headless "<job>"` 作为 command runtime；这是 one-shot session，当前不提供原生会话续接。',
      'dsh 0.3.0 要求 Node.js ^24.22.3 || >=26.13.1；若镜像内 Node 不满足，安装会因 engine-strict 失败。',
    ],
    capabilities: { chatRoutable: true, modelDiscovery: false, sessionResume: false },
    knownVersions: ['0.3.0-rc.2', '0.2.2-rc.5'],
    modelProxySupport: { mode: 'managed-config', detail: 'Merges ~/.dsh/profiles/headless/cordis.patch.yml: adds llm-pi-ai.providers.she-proxy and a missing agent-default-model while preserving user providers and comments.' },
    smokeArgs: ['--version'],
    runtime: {
      kind: 'dsh',
      mode: 'command',
      command: ['sleep', 'infinity'],
    },
    exampleCommand: 'dsh --version',
  }),
  recipe({
    id: 'qwen-code-0',
    label: 'Qwen Code 0（sidecar / Team MCP）',
    description: 'Qwen Code 0.x ACP + SHE runtime sidecar：支持多 Session 并行、session resume、session-scoped Team MCP tools 和 model-proxy。',
    packageName: '@qwen-code/qwen-code',
    version: '0.29.5',
    binary: 'qwen',
    image: 'she-qwen-code0-worker:0.1.0',
    networkMode: 'egress',
    requirements: ['Node.js >= 22', '可用 npm registry（构建 worker 镜像时）', 'Qwen provider 由 sandbox-native auth 或 model-proxy capability 提供'],
    recommendedResources: { cpus: 2, memoryMb: 4096, pids: 1024 },
    notes: [
      '这是 SHE runtime sidecar 版本，不是旧的 qwen-code command runtime。',
      'worker 镜像由 she-agent-runtime sidecar 启动 qwen --acp；SHE 通过 HTTP/UDS runtime 协议调用。',
      '每个 ACP Session 注入独立 Team MCP token，工具调用按 Session 路由，不同 Session 可并行。',
      'SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS 默认 2；设为 1 可回退串行。',
      'model-proxy / egress-proxy 下由 broker 写入非 secret Qwen provider 配置，真实 key 不进入 sandbox。',
    ],
    capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true, promptConcurrency: 2 },
    knownVersions: ['0.29.5'],
    modelProxySupport: { mode: 'managed-config', detail: 'Uses the reviewed Qwen 0.x provider writer; the SHE ACP sidecar starts qwen --acp and routes model calls through the host proxy when configured.' },
    smokeArgs: ['--version'],
    runtime: {
      kind: 'qwen-code-0',
      mode: 'http',
      containerPort: 4102,
      healthPath: '/v1/health',
      command: ['she-qwen-code0-start'],
    },
    imageBuildMode: 'runtime-worker',
    imageBuildBaseImage: 'node:24-bookworm',
    imageBuildNetwork: ['npm registry'],
    exampleCommand: 'qwen --version',
  }),
  recipe({
    id: 'hermes',
    label: 'Hermes Agent',
    description: 'Hermes Agent npm bridge；首次安装/启动可能下载受管 Python runtime。',
    packageName: 'hermes-agent',
    version: '0.23.4',
    binary: 'hermes',
    requirements: ['Node.js >= 20', 'git/curl', 'Python 由 hermes-agent 的 uv 受管运行时提供', 'network egress'],
    notes: [
      '首次安装或首次启动可能耗时 1–2 分钟并访问 GitHub。',
      'Hermes 的 profile、模型 API key 和审批配置仍需在容器内单独配置。',
    ],
    timeoutMs: 900_000,
    modelProxySupport: { mode: 'unsupported', detail: 'Hermes provisioning downloads uv and the upstream checkout from GitHub on first use; a model-proxy sandbox cannot bootstrap this without network. Use an egress sandbox then convert, or provide a fully provisioned custom image.' },
    imageBuildNetwork: ['npm registry', 'github.com', 'GitHub Releases (uv)', 'PyPI via uv'],
    imageBuildWarning: 'Hermes npm postinstall downloads uv from GitHub Releases and clones NousResearch/hermes-agent. Build only on a host with reliable GitHub access; otherwise install in an egress sandbox and convert it to model-proxy.',
    smokeArgs: ['--version'],
    exampleCommand: 'hermes --help',
  }),
  recipe({
    id: 'pi',
    label: 'Pi coding agent',
    description: 'Pi coding agent CLI，包含 read/bash/edit/write 工具与会话管理。',
    packageName: '@mariozechner/pi-coding-agent',
    version: '0.73.1',
    binary: 'pi',
    requirements: ['Node.js >= 20.6', '可用 npm registry'],
    notes: [
      'Pi 的模型 provider/API key 仍需在容器内配置。',
      '当前 recipe 只安装 CLI，不自动启动 agent 进程。',
    ],
    modelProxySupport: { mode: 'managed-config', detail: 'Writes ~/.pi/agent/models.json provider she-proxy using SHE_MODEL_PROXY_API_KEY.' },
    smokeArgs: ['--version'],
    exampleCommand: 'pi --help',
  }),
  recipe({
    id: 'kimi',
    label: 'Kimi Code',
    description: 'Moonshot AI Kimi Code CLI；可读改代码、执行 shell、搜索文件和访问网页。',
    packageName: '@moonshot-ai/kimi-code',
    version: '2.8.1',
    binary: 'kimi',
    requirements: ['Node.js >= 22.19', '可用 npm registry', '首次使用需 Kimi OAuth 或平台 API key'],
    notes: [
      '官方提供 npm 全局安装：npm install -g @moonshot-ai/kimi-code。',
      'Kimi Code 首次启动需要在 CLI 内完成 /login；SHE 不接收 OAuth 或 API key。',
      '当前 recipe 只完成安装/验证；Kimi Code 的 session/prompt adapter 尚未接入，不能作为 Chat/Task target。',
    ],
    knownVersions: ['2.8.1', '2.8.0', '2.7.3'],
    modelProxySupport: { mode: 'managed-config', detail: 'Creates a new ~/.kimi-code/config.toml provider she-proxy with api_key_env=SHE_MODEL_PROXY_API_KEY; existing config is preserved.' },
    smokeArgs: ['--version'],
    exampleCommand: 'kimi --version',
  }),
  recipe({
    id: 'qwen',
    label: 'Qwen Code',
    description: 'QwenLM Qwen Code CLI；支持交互 TUI、headless -p、模型 provider 配置和 session 管理。',
    packageName: '@qwen-code/qwen-code',
    version: '0.29.1',
    binary: 'qwen',
    requirements: ['Node.js >= 22', '可用 npm registry', 'Qwen OAuth 或 provider API key'],
    notes: [
      '官方提供 npm 全局安装：npm install -g @qwen-code/qwen-code。',
      'SHE 使用 Qwen Code headless stream-json + --session-id/--resume 作为 command runtime。',
      '首次使用需要在 sandbox 内完成 Qwen auth；SHE 不接收或回显 provider secret。',
      '模型发现尚未实现，新 session 使用 agent 自身默认模型；可配置非 secret model override。',
    ],
    knownVersions: ['0.29.1', '0.29.0', '0.28.1'],
    modelProxySupport: { mode: 'managed-config', detail: 'Merges modelProviders.openai and selectedType=openai into ~/.qwen/settings.json.' },
    smokeArgs: ['--version'],
    runtime: {
      kind: 'qwen-code',
      mode: 'command',
      command: ['sleep', 'infinity'],
    },
    exampleCommand: 'qwen --version',
  }),
  recipe({
    id: 'zcode',
    label: 'ZCode ACP bridge',
    description: 'ZCode headless app-server 的 ACP 桥接器；需要官方 ZCode CLI/runtime 和 ZCode 凭据。',
    packageName: 'zcode-acp-server',
    version: '0.98.0',
    binary: 'zcode-acp',
    requirements: ['Node.js >= 22', '官方 ZCode CLI / desktop runtime', 'ZCODE_BIN 或可发现的 zcode 命令', 'ZCode 凭据位于 ZCODE_HOME'],
    notes: [
      'zcode-acp-server 是 ACP bridge，不是 ZCode agent runtime 本身；单独 npm 安装不能独立运行 agent。',
      '官方 ZCode runtime/凭据需由用户显式提供；SHE 不复制 ~/.zcode 凭据。',
      '当前只标记为 bridge-only，尚未接入 ACP adapter，不能作为 Chat/Task target。',
    ],
    runtimeStatus: 'bridge-only',
    knownVersions: ['0.98.0', '0.97.0', '0.96.4'],
    modelProxySupport: { mode: 'unsupported', detail: 'zcode-acp is only a bridge. It requires an external ZCode runtime and ZCode credentials; it is not a standalone model-proxy agent image.' },
    imageBuildNetwork: ['npm registry', 'external ZCode runtime required at runtime'],
    imageBuildWarning: 'The built image contains only the zcode-acp bridge, not the ZCode agent runtime. Do not treat it as a complete preinstalled Agent.',
    smokeArgs: ['--version'],
    exampleCommand: 'zcode-acp --help',
  }),
]

const RECOMMENDED_AGENT_ORDER = ['opencode', 'dsh-acp', 'dsh-acp-minimal', 'qwen-code-0']

export function sandboxAgentRecipeCatalog() {
  const rank = new Map(RECOMMENDED_AGENT_ORDER.map((id, index) => [id, index]))
  return [...SANDBOX_AGENT_RECIPES]
    .sort((left, right) => (rank.get(left.id) ?? 100) - (rank.get(right.id) ?? 100))
    .map(({ schema, id, label, description, packageName, version, binary, image, networkMode, requirements, notes, runtimeStatus, capabilities, knownVersions, install, verify, bootstrap, smoke, modelProxySupport, imageBuildNetwork, imageBuildWarning, imageBuildMode, imageBuildBaseImage, runtime, exampleCommand }) => ({
    schema,
    id,
    label,
    description,
    packageName,
    version,
    binary,
    image,
    networkMode,
    requirements,
    notes,
    runtimeStatus,
    capabilities,
    knownVersions,
    install,
    verify,
    bootstrap,
    smoke,
    modelProxySupport,
    imageBuildNetwork,
    ...(imageBuildWarning === undefined ? {} : { imageBuildWarning }),
    imageBuildMode,
    ...(imageBuildBaseImage === undefined ? {} : { imageBuildBaseImage }),
    ...(runtime === undefined ? {} : { runtime }),
    ...(exampleCommand === undefined ? {} : { exampleCommand }),
  }))
}

export function sandboxAgentRecipeWithVersion(agentId, version) {
  const base = SANDBOX_AGENT_RECIPES.find(item => item.id === agentId)
  if (base === undefined) throw new Error(`unknown sandbox agent: ${agentId}`)
  const text = String(version ?? '').trim()
  if (!/^[0-9A-Za-z][0-9A-Za-z.+-]{0,79}$/.test(text)) throw new Error('agent version is invalid')
  return recipe({ ...base, version: text })
}
