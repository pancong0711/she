/** Pure operational-readiness projection for the PWA dashboard. */

import type {
  AgentInstanceView,
  GatewayTaskSnapshot,
  ModelProxyStatusView,
  SandboxView,
} from '@she/protocol'

export type ReadinessStatus = 'ok' | 'warn' | 'fail'
export type ReadinessTarget = 'setup' | 'model-access' | 'sandboxes' | 'agents' | 'tasks'

export interface OperationalReadinessInput {
  readonly companionOnline: boolean
  readonly controlOnline: boolean
  readonly brokerOnline: boolean
  readonly modelProxy: ModelProxyStatusView | null
  readonly credentialCount: number | null
  readonly capabilityCount: number | null
  readonly sandboxes: readonly SandboxView[]
  readonly agents: readonly AgentInstanceView[]
  readonly tasks: readonly GatewayTaskSnapshot[]
}

export interface OperationalReadinessCheck {
  readonly id: string
  readonly label: string
  readonly status: ReadinessStatus
  readonly detail: string
  readonly target?: ReadinessTarget
}

export interface OperationalReadinessReport {
  readonly status: ReadinessStatus
  readonly ok: number
  readonly warn: number
  readonly fail: number
  readonly checks: readonly OperationalReadinessCheck[]
}

function aggregateStatus(checks: readonly OperationalReadinessCheck[]): ReadinessStatus {
  if (checks.some(check => check.status === 'fail')) return 'fail'
  if (checks.some(check => check.status === 'warn')) return 'warn'
  return 'ok'
}

export function buildOperationalReadiness(input: OperationalReadinessInput): OperationalReadinessReport {
  const checks: OperationalReadinessCheck[] = []
  checks.push({
    id: 'companion',
    label: 'Companion',
    status: input.companionOnline ? 'ok' : 'fail',
    detail: input.companionOnline ? '本地 companion API 可达' : 'companion 不可达；安装、更新和本地 API 会不可用',
    target: 'setup',
  })
  checks.push({
    id: 'control-plane',
    label: 'Control plane',
    status: input.controlOnline ? 'ok' : 'fail',
    detail: input.controlOnline ? 'gateway.v1 与调度状态可读' : '控制面离线，无法提交或查询任务',
    target: 'setup',
  })
  checks.push({
    id: 'broker',
    label: 'Sandbox broker',
    status: input.brokerOnline ? 'ok' : 'warn',
    detail: input.brokerOnline ? 'Docker broker 与 sandbox API 可达' : 'broker 离线；现有任务可继续，但不能管理 sandbox',
    target: 'sandboxes',
  })

  const proxy = input.modelProxy
  checks.push({
    id: 'model-proxy',
    label: 'Model proxy',
    status: proxy === null ? 'warn' : proxy.state === 'running' ? 'ok' : proxy.state === 'error' ? 'fail' : 'warn',
    detail: proxy === null
      ? '无法读取 model proxy 状态'
      : proxy.state === 'running'
        ? `运行中 · ${String(proxy.activeCapabilities)} 个 active capability`
        : `状态 ${proxy.state}${proxy.lastError === undefined ? '' : ` · ${proxy.lastError}`}`,
    target: 'model-access',
  })
  checks.push({
    id: 'credentials',
    label: 'Host API keys',
    status: input.credentialCount === null ? 'warn' : input.credentialCount > 0 ? 'ok' : 'warn',
    detail: input.credentialCount === null
      ? '无法读取宿主 credential store'
      : input.credentialCount > 0
        ? `${String(input.credentialCount)} 条宿主凭据；一个 key 可分配给多个 sandbox`
        : '还没有宿主 API key；model-proxy sandbox 无法创建',
    target: 'model-access',
  })
  checks.push({
    id: 'capabilities',
    label: 'Proxy capabilities',
    status: input.capabilityCount === null ? 'warn' : input.capabilityCount > 0 ? 'ok' : 'warn',
    detail: input.capabilityCount === null
      ? '无法读取 capability metadata'
      : input.capabilityCount > 0
        ? `${String(input.capabilityCount)} 个 opaque capability 已签发`
        : '还没有 model-proxy capability；创建 sandbox 后自动签发',
    target: 'model-access',
  })

  const failedSandboxes = input.sandboxes.filter(sandbox => sandbox.status === 'failed' || sandbox.status === 'unknown')
  const runningSandboxes = input.sandboxes.filter(sandbox => sandbox.status === 'running')
  const unhealthyProxies = input.sandboxes.filter(sandbox => sandbox.modelProxy !== undefined && sandbox.modelProxy.state !== 'running')
  checks.push({
    id: 'sandboxes',
    label: 'Sandboxes',
    status: failedSandboxes.length > 0 || unhealthyProxies.length > 0 ? 'warn' : 'ok',
    detail: input.sandboxes.length === 0
      ? '还没有 sandbox'
      : `${String(runningSandboxes.length)}/${String(input.sandboxes.length)} running`
        + (failedSandboxes.length === 0 ? '' : ` · ${String(failedSandboxes.length)} failed/unknown`)
        + (unhealthyProxies.length === 0 ? '' : ` · ${String(unhealthyProxies.length)} proxy degraded`),
    target: 'sandboxes',
  })

  const enabledAgents = input.agents.filter(agent => agent.enabled)
  const unhealthyAgents = enabledAgents.filter(agent => agent.health === 'unhealthy' || agent.health === 'degraded')
  checks.push({
    id: 'agents',
    label: 'Agents',
    status: enabledAgents.length === 0 ? 'warn' : unhealthyAgents.length > 0 ? 'warn' : 'ok',
    detail: enabledAgents.length === 0
      ? '还没有启用的 Agent'
      : `${String(enabledAgents.length)} enabled`
        + (unhealthyAgents.length === 0 ? '' : ` · ${String(unhealthyAgents.length)} degraded/unhealthy`),
    target: 'agents',
  })

  const failedTasks = input.tasks.filter(task => task.status === 'failed' || task.status === 'needs_attention')
  const runningTasks = input.tasks.filter(task => ['dispatching', 'submitted', 'running'].includes(task.status))
  checks.push({
    id: 'tasks',
    label: 'Tasks',
    status: failedTasks.length > 0 ? 'warn' : 'ok',
    detail: input.tasks.length === 0
      ? '还没有任务'
      : `${String(runningTasks.length)} running · ${String(failedTasks.length)} attention`,
    target: 'tasks',
  })

  return {
    status: aggregateStatus(checks),
    ok: checks.filter(check => check.status === 'ok').length,
    warn: checks.filter(check => check.status === 'warn').length,
    fail: checks.filter(check => check.status === 'fail').length,
    checks,
  }
}
