/** Reviewed, pinned agent runtime recipes for sandbox bootstrap and install. */

const NODE_FULL_IMAGE = 'node:24-bookworm'

function shellJoin(lines) {
  return ['sh', '-lc', ['set -eu', ...lines].join('\n')]
}

function installScript(recipe) {
  return [
    'export HOME=/home/agent',
    'export PATH="/home/agent/.local/bin:$PATH"',
    `export NPM_CONFIG_PREFIX=/home/agent/.agents/${recipe.id}/${recipe.version}`,
    'export NPM_CONFIG_REGISTRY="${NPM_CONFIG_REGISTRY:-https://registry.npmmirror.com/}"',
    'mkdir -p /home/agent/.local/bin /home/agent/.config /home/agent/.local/share /home/agent/.agents /cache/npm',
    `PREFIX=/home/agent/.agents/${recipe.id}/${recipe.version}`,
    'rm -rf "$PREFIX"',
    'mkdir -p "$PREFIX"',
    `npm install --global --prefix "$PREFIX" --no-fund --no-audit --loglevel=warn ${recipe.packageName}@${recipe.version}`,
    `ln -sfn "$PREFIX/bin/${recipe.binary}" /home/agent/.local/bin/${recipe.binary}`,
    `ln -sfn "$PREFIX" /home/agent/.agents/${recipe.id}/current`,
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
          `exec ${input.runtime.command.join(' ')}`,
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
    exampleCommand: input.exampleCommand,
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
    id: 'dsh',
    label: 'dsh',
    description: 'DeepSeek Harness CLI；需要 Node.js >= 24.9。',
    packageName: '@deepseek-ai/dsh',
    version: '0.2.2-rc.5',
    binary: 'dsh',
    requirements: ['Node.js >= 24.9', '可用 npm registry', 'profile 配置需用户提供'],
    notes: [
      'dsh 是 profile/plugin CLI；headless profile 首次使用会自动初始化，但 provider/auth 仍需在 sandbox 内配置。',
      'SHE 使用 `dsh --profile headless "<job>"` 作为 command runtime；这是 one-shot session，当前不提供原生会话续接。',
      '当前 recipe 使用 node:24-bookworm，若镜像内 Node 低于 24.9 会在安装时失败。',
    ],
    capabilities: { chatRoutable: true, modelDiscovery: false, sessionResume: false },
    runtime: {
      kind: 'dsh',
      mode: 'command',
      command: ['sleep', 'infinity'],
    },
    exampleCommand: 'dsh --version',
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
    timeoutMs: 300_000,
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
    exampleCommand: 'zcode-acp --help',
  }),
]

export function sandboxAgentRecipeCatalog() {  return SANDBOX_AGENT_RECIPES.map(({ schema, id, label, description, packageName, version, binary, image, networkMode, requirements, notes, runtimeStatus, capabilities, knownVersions, install, verify, bootstrap, runtime, exampleCommand }) => ({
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
