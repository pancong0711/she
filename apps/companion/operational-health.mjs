/** Pure unified operational-health projection for the companion API and PWA. */

export const OPERATIONAL_HEALTH_SCHEMA = 1

const ROUTES = Object.freeze({
  setup: '#/setup',
  'model-access': '#/model-access',
  sandboxes: '#/sandboxes',
  agents: '#/agents',
  tasks: '#/tasks',
  gateway: '#/gateway',
})

function aggregateStatus(checks) {
  if (checks.some(check => check.status === 'fail')) return 'fail'
  if (checks.some(check => check.status === 'warn')) return 'warn'
  return 'ok'
}

function check(input) {
  return {
    id: input.id,
    label: input.label,
    status: input.status,
    detail: input.detail,
    remediation: input.remediation,
    ...(input.target === undefined ? {} : { target: input.target, route: ROUTES[input.target] }),
  }
}

export function buildOperationalHealth(input) {
  const companion = input?.companion ?? {}
  const control = input?.control ?? { reachable: false }
  const broker = input?.broker ?? { reachable: false }
  const modelProxy = input?.modelProxy ?? null
  const credentialCount = Number.isInteger(input?.credentialCount) ? input.credentialCount : null
  const capabilityCount = Number.isInteger(input?.capabilityCount) ? input.capabilityCount : null
  const sandboxes = Array.isArray(input?.sandboxes) ? input.sandboxes : []
  const agents = Array.isArray(input?.agents) ? input.agents : []
  const tasks = Array.isArray(input?.tasks) ? input.tasks : []
  const connectors = Array.isArray(input?.connectors) ? input.connectors : []
  const health = input?.controlHealth ?? null
  const errors = Array.isArray(input?.errors) ? input.errors.filter(value => typeof value === 'string' && value !== '') : []

  const checks = []
  checks.push(check({
    id: 'companion',
    label: 'Companion',
    status: 'ok',
    detail: `本地 companion API 可达${companion.version === undefined ? '' : ` · v${String(companion.version)}`}${companion.supervised === true ? ' · supervisor' : ' · non-supervised'}`,
    remediation: '如果 companion 不可达，重新启动 launcher 或运行 pnpm companion。',
    target: 'setup',
  }))

  checks.push(check({
    id: 'control-plane',
    label: 'Control plane',
    status: control.reachable === true ? 'ok' : 'fail',
    detail: control.reachable === true
      ? `gateway.v1 可读${health?.worker?.state === undefined ? '' : ` · worker ${String(health.worker.state)}`}`
      : `控制面不可达${control.error === undefined ? '' : ` · ${String(control.error)}`}`,
    remediation: '启动或修复 core，然后确认 control.sock 与 token 可读。',
    target: 'setup',
  }))

  checks.push(check({
    id: 'broker',
    label: 'Sandbox broker',
    status: broker.reachable === true ? 'ok' : 'warn',
    detail: broker.reachable === true
      ? `Docker broker 可达 · ${String(sandboxes.length)} sandbox`
      : `broker 离线${broker.error === undefined ? '' : ` · ${String(broker.error)}`}；现有任务可继续，但不能管理 sandbox`,
    remediation: '启动 broker 并检查 Docker daemon 与 broker token。',
    target: 'sandboxes',
  }))

  checks.push(check({
    id: 'model-proxy',
    label: 'Model proxy',
    status: modelProxy === null ? 'warn' : modelProxy.state === 'running' ? 'ok' : modelProxy.state === 'error' ? 'fail' : 'warn',
    detail: modelProxy === null
      ? '无法读取 model proxy 状态'
      : modelProxy.state === 'running'
        ? `运行中 · ${String(modelProxy.activeCapabilities)} 个 active capability`
        : `状态 ${String(modelProxy.state)}${modelProxy.lastError === undefined ? '' : ` · ${String(modelProxy.lastError)}`}`,
    remediation: '检查 control-plane host model proxy 配置、Unix socket、价格表与 capability store。',
    target: 'model-access',
  }))

  checks.push(check({
    id: 'credentials',
    label: 'Host API keys',
    status: credentialCount === null ? 'warn' : credentialCount > 0 ? 'ok' : 'warn',
    detail: credentialCount === null
      ? '无法读取宿主 credential store'
      : credentialCount > 0
        ? `${String(credentialCount)} 条宿主凭据；secret 仅保存在宿主`
        : '还没有宿主 API key；model-proxy sandbox 无法创建',
    remediation: '在 Model Access 保存 provider API key，再分配给 sandbox。',
    target: 'model-access',
  }))

  checks.push(check({
    id: 'capabilities',
    label: 'Proxy capabilities',
    status: capabilityCount === null ? 'warn' : capabilityCount > 0 ? 'ok' : 'warn',
    detail: capabilityCount === null
      ? '无法读取 capability metadata'
      : capabilityCount > 0
        ? `${String(capabilityCount)} 个 opaque capability 已签发`
        : '还没有 model-proxy capability；创建 sandbox 后自动签发',
    remediation: '创建或重新分配 model-proxy sandbox；检查 capability store 权限。',
    target: 'model-access',
  }))

  const failedSandboxes = sandboxes.filter(sandbox => sandbox?.status === 'failed' || sandbox?.status === 'unknown')
  const runningSandboxes = sandboxes.filter(sandbox => sandbox?.status === 'running')
  const unhealthyProxies = sandboxes.filter(sandbox => sandbox?.modelProxy !== undefined && sandbox.modelProxy?.state !== 'running')
  checks.push(check({
    id: 'sandboxes',
    label: 'Sandboxes',
    status: failedSandboxes.length > 0 || unhealthyProxies.length > 0 ? 'warn' : 'ok',
    detail: sandboxes.length === 0
      ? '还没有 sandbox'
      : `${String(runningSandboxes.length)}/${String(sandboxes.length)} running`
        + (failedSandboxes.length === 0 ? '' : ` · ${String(failedSandboxes.length)} failed/unknown`)
        + (unhealthyProxies.length === 0 ? '' : ` · ${String(unhealthyProxies.length)} proxy degraded`),
    remediation: '打开 Sandboxes 查看 lastError、容器日志与诊断/修复。',
    target: 'sandboxes',
  }))

  const enabledAgents = agents.filter(agent => agent?.enabled === true)
  const unhealthyAgents = enabledAgents.filter(agent => agent?.health === 'unhealthy' || agent?.health === 'degraded')
  checks.push(check({
    id: 'agents',
    label: 'Agents',
    status: enabledAgents.length === 0 ? 'warn' : unhealthyAgents.length > 0 ? 'warn' : 'ok',
    detail: enabledAgents.length === 0
      ? '还没有启用的 Agent'
      : `${String(enabledAgents.length)} enabled`
        + (unhealthyAgents.length === 0 ? '' : ` · ${String(unhealthyAgents.length)} degraded/unhealthy`),
    remediation: '检查 Agent endpoint、sandbox runtime 与 health；必要时重建 registration。',
    target: 'agents',
  }))

  const enabledConnectors = connectors.filter(connector => connector?.enabled !== false)
  const readyConnectors = enabledConnectors.filter(connector => connector?.ready === true)
  const unreachableConnectors = enabledConnectors.filter(connector => connector?.reachable === false)
  checks.push(check({
    id: 'connectors',
    label: 'Connectors',
    status: enabledConnectors.length === 0 ? 'warn' : unreachableConnectors.length > 0 || readyConnectors.length !== enabledConnectors.length ? 'warn' : 'ok',
    detail: enabledConnectors.length === 0
      ? '还没有启用的 connector'
      : `${String(readyConnectors.length)}/${String(enabledConnectors.length)} ready`
        + (unreachableConnectors.length === 0 ? '' : ` · ${String(unreachableConnectors.length)} unreachable`),
    remediation: '打开 Gateway 检查 connector registry、loopback status endpoint、平台连接与 SHE gateway 能力。',
    target: 'gateway',
  }))

  const failedTasks = tasks.filter(task => task?.status === 'failed' || task?.status === 'needs_attention')
  const runningTasks = tasks.filter(task => ['dispatching', 'submitted', 'running'].includes(task?.status))
  checks.push(check({
    id: 'tasks',
    label: 'Tasks',
    status: failedTasks.length > 0 ? 'warn' : 'ok',
    detail: tasks.length === 0
      ? '还没有任务'
      : `${String(runningTasks.length)} running · ${String(failedTasks.length)} attention`,
    remediation: '打开 Tasks 查看失败原因、重试或取消。',
    target: 'tasks',
  }))

  if (health?.worker?.enabled === false) {
    checks.push(check({
      id: 'worker',
      label: 'Worker',
      status: 'warn',
      detail: 'core 任务 worker 未启用；所有 Agent 任务（含 sandbox 与 Team Coordinator）都不会执行',
      remediation: '在 Settings → Agent Worker 勾选“启用 core 任务 worker”并重启 core；sandbox Agent 不需要宿主 OpenCode。',
      target: 'setup',
    }))
  }
  if (health?.scheduler?.enabled === false) {
    checks.push(check({
      id: 'scheduler',
      label: 'Scheduler',
      status: 'warn',
      detail: 'scheduler 未启用；周期任务不会触发',
      remediation: '在 Settings 启用 scheduler 并重启 core。',
      target: 'setup',
    }))
  }

  const reportedErrors = errors.length === 0 ? [] : [...new Set(errors)]
  const status = aggregateStatus(checks)
  return {
    schema: OPERATIONAL_HEALTH_SCHEMA,
    generatedAt: Number.isFinite(input?.now) ? input.now : Date.now(),
    status,
    ok: checks.filter(item => item.status === 'ok').length,
    warn: checks.filter(item => item.status === 'warn').length,
    fail: checks.filter(item => item.status === 'fail').length,
    checks,
    components: {
      companion: {
        version: companion.version ?? null,
        supervised: companion.supervised === true,
      },
      control: {
        reachable: control.reachable === true,
        worker: health?.worker?.state ?? null,
        schedulerLeader: health?.scheduler?.leader === true,
      },
      broker: {
        reachable: broker.reachable === true,
      },
      modelProxy: {
        state: modelProxy?.state ?? null,
        activeCapabilities: modelProxy?.activeCapabilities ?? null,
      },
      credentials: { count: credentialCount },
      capabilities: { count: capabilityCount },
      sandboxes: {
        total: sandboxes.length,
        running: runningSandboxes.length,
        failed: failedSandboxes.length,
        proxyDegraded: unhealthyProxies.length,
      },
      agents: {
        enabled: enabledAgents.length,
        unhealthy: unhealthyAgents.length,
      },
      tasks: {
        total: tasks.length,
        running: runningTasks.length,
        attention: failedTasks.length,
      },
      connectors: {
        total: connectors.length,
        enabled: enabledConnectors.length,
        ready: readyConnectors.length,
        unreachable: unreachableConnectors.length,
      },
    },
    ...(reportedErrors.length === 0 ? {} : { errors: reportedErrors }),
  }
}
