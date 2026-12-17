/** Resolve host and sandbox agent instances into live AgentAdapter runtimes. */

import { OpenCodeAgentAdapter } from '@she/agent-opencode'
import type { AgentAdapter, AgentHostToolHandler } from '@she/agent-sdk'
import type { SandboxBrokerClient } from '@she/client'
import type {
  AgentDiagnosticCheckView,
  AgentDiagnosticsView,
  AgentInstanceView,
  AgentModelOptionView,
  AgentModelRef,
  SandboxView,
  UpdateAgentRegistrationRequest,
} from '@she/protocol'
import type { AgentRegistration, AgentRegistrationRepository } from '@she/core'
import {
  DshSandboxDriver,
  DshCommandSandboxDriver,
  OpenCodeSandboxDriver,
  QoderLegacySandboxDriver,
  QoderSandboxDriver,
  QwenCode0SidecarSandboxDriver,
  QwenCodeSandboxDriver,
  type SandboxAgentRuntimeDriver,
  type SandboxTeamToolHandler,
} from './agent-runtime/index.js'

export const HOST_OPENCODE_AGENT_ID = 'host:opencode-default'

type SandboxTeamToolsPolicy = 'none' | 'worker' | 'coordinator'

function sandboxTeamToolsPolicy(sandbox: SandboxView): SandboxTeamToolsPolicy {
  if (sandbox.agentRuntime?.teamToolsPolicy !== undefined) return sandbox.agentRuntime.teamToolsPolicy
  // Backward-compatible role fallback: legacy worker sandboxes keep
  // worker-scoped Team tools so they can reply to a coordinator. Legacy
  // secretary/custom sandboxes retain the previous coordinator behavior.
  return sandbox.agentRole === 'worker' ? 'worker' : 'coordinator'
}

export interface HostAgentRuntimeConfig {
  readonly endpoint: string
  readonly username: string
  readonly credentialFile: string
  readonly workspacePath: string
  readonly model?: AgentModelRef
}

export interface ResolvedAgentRuntime {
  readonly agentId: string
  readonly agent: AgentAdapter
  readonly workspaceKey: string
  readonly workspacePath: string
  readonly sandboxName?: string
  readonly model?: AgentModelRef
  /** Default Agent composition preset for new runtime sessions. */
  readonly agentPreset?: string
  /** Sandbox agents use their in-container agent config instead of host model. */
  readonly ignoreDefaultModel?: boolean
}

interface SandboxCredential {
  readonly password: string
  readonly version?: string
}

import { deriveHostAgentCapabilityProfile, deriveSandboxAgentCapabilityProfile } from './agent-runtime/agent-capability-profile.js'
import { isDshAcpAgent, normalizeDshAgentPreset } from './agent-preset.js'

export class AgentRuntimeManager {
  private readonly sandboxHealthCache = new Map<string, { readonly checkedAt: number; readonly view: AgentInstanceView }>()
  private readonly sandboxDrivers: ReadonlyMap<string, SandboxAgentRuntimeDriver>
  private readonly dshCommandDriver = new DshCommandSandboxDriver()
  private readonly qoderLegacyDriver = new QoderLegacySandboxDriver()
  private teamToolHandler: SandboxTeamToolHandler | undefined
  private hostToolHandler: AgentHostToolHandler | undefined

  constructor(
    private readonly host: HostAgentRuntimeConfig,
    private readonly broker: SandboxBrokerClient | undefined,
    private readonly registrations?: AgentRegistrationRepository,
    private readonly now: () => number = Date.now,
  ) {
    const drivers: readonly SandboxAgentRuntimeDriver[] = [
      new OpenCodeSandboxDriver(),
      new QwenCodeSandboxDriver(),
      new QwenCode0SidecarSandboxDriver(),
      new DshSandboxDriver(),
      new QoderSandboxDriver(),
    ]
    this.sandboxDrivers = new Map(drivers.map(driver => [driver.kind, driver]))
  }

  /** Wire host-mediated Team tools after control-plane services are constructed. */
  setTeamToolHandler(handler: SandboxTeamToolHandler | undefined): void {
    this.teamToolHandler = handler
    this.hostToolHandler = handler === undefined
      ? undefined
      : {
          enabled: true,
          handleToolRequest: async (request, context) => await handler({
            actor: {
              requestId: context.requestId,
              agentId: context.agentId,
              sessionId: context.sessionId,
              promptId: context.promptId,
              ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
              ...(context.topicId === undefined ? {} : { topicId: context.topicId }),
            },
            toolName: request.toolName as import('@she/protocol').TeamToolName,
            input: request.input,
          }),
        }
  }

  private driverFor(kind: string, sandbox?: SandboxView): SandboxAgentRuntimeDriver | undefined {
    const runtime = sandbox?.agentRuntime
    const sidecar = runtime?.healthPath === '/v1/health' || runtime?.containerPort === 4100
      || runtime?.containerPort === 4101 || runtime?.containerPort === 4102 || runtime?.containerPort === 4103
    if (kind === 'dsh' && sandbox !== undefined && !sidecar) {
      // Legacy dsh headless command runtime. A persisted dsh-web HTTP sandbox
      // is no longer supported because the dsh-web recipe was retired.
      if (runtime?.mode === 'http') return undefined
      return this.dshCommandDriver
    }
    if (kind === 'qoder' && sandbox !== undefined && !sidecar) return this.qoderLegacyDriver
    return this.sandboxDrivers.get(kind)
  }

  private async configuredModel(agentId: string, fallback?: AgentModelRef): Promise<AgentModelRef | undefined> {
    const registration = this.registrations === undefined ? undefined : await this.registrations.get(agentId)
    const metadata = registration?.metadata
    const providerId = metadata?.modelProvider?.trim()
    const modelId = metadata?.modelId?.trim()
    if (providerId === undefined || providerId === '' || modelId === undefined || modelId === '') return fallback
    return {
      providerId,
      modelId,
      ...(metadata?.modelVariant?.trim() ? { variant: metadata.modelVariant.trim() } : {}),
      ...(metadata?.modelEffort?.trim() ? { effort: metadata.modelEffort.trim() } : {}),
    }
  }

  private async configuredAgentPreset(agentId: string): Promise<string | undefined> {
    const raw = (await this.registrations?.get(agentId))?.metadata?.agentPreset?.trim()
    return raw === undefined || raw === '' ? undefined : raw
  }

  private registrationContent(registration: AgentRegistration): string {
    const { createdAt: _createdAt, updatedAt: _updatedAt, lastSeenAt: _lastSeenAt, ...stable } = registration
    return JSON.stringify(stable)
  }

  private async mergedView(view: AgentInstanceView, existing?: AgentRegistration): Promise<AgentInstanceView> {
    if (this.registrations === undefined) return view
    const registration = existing ?? await this.registrations.get(view.id)
    const userDisabled = registration?.metadata?.userDisabled === 'true'
    const displayName = registration?.metadata?.displayNameOverride?.trim()
    const concurrencyRaw = registration?.metadata?.agentConcurrencyLimit?.trim()
    const concurrencyLimit = concurrencyRaw === undefined ? undefined : Number(concurrencyRaw)
    const model = await this.configuredModel(view.id, view.model)
    const agentPreset = await this.configuredAgentPreset(view.id)
    const next: AgentInstanceView = {
      ...view,
      ...(displayName === undefined || displayName === '' ? {} : { displayName }),
      enabled: userDisabled ? false : view.enabled,
      ...(userDisabled ? { disabledByUser: true } : {}),
      ...(model === undefined ? {} : { model }),
      ...(agentPreset === undefined ? {} : { agentPreset }),
      ...(concurrencyLimit === undefined || !Number.isInteger(concurrencyLimit) || concurrencyLimit < 1
        ? {}
        : { concurrencyLimit }),
    }
    const nextRegistration = this.registrationOf(next, registration)
    // Read paths (PWA polling, task submit) call list()/get() frequently. Only
    // persist when the registration content actually changed so reads do not
    // turn into unconditional SQLite writes.
    if (registration === undefined || this.registrationContent(registration) !== this.registrationContent(nextRegistration)) {
      await this.registrations.save(nextRegistration)
    }
    return next
  }

  private storedView(existing: AgentRegistration): AgentInstanceView {
    return {
      id: existing.id,
      displayName: existing.displayName,
      kind: existing.kind,
      adapterId: existing.adapterId,
      runtime: existing.runtime,
      ...(existing.endpoint === undefined ? {} : { endpoint: existing.endpoint }),
      ...(existing.sandboxName === undefined ? {} : { sandboxName: existing.sandboxName }),
      ...(existing.workspaceKey === undefined ? {} : { workspaceKey: existing.workspaceKey }),
      health: 'unhealthy',
      enabled: false,
      ...(existing.metadata?.userDisabled === 'true' ? { disabledByUser: true } : {}),
      ...(existing.version === undefined ? {} : { version: existing.version }),
      detail: existing.detail ?? 'agent runtime is not currently discovered',
      capabilities: existing.capabilities,
      ...(existing.lastCheckedAt === undefined ? {} : { lastCheckedAt: existing.lastCheckedAt }),
      ...(existing.metadata?.agentPreset?.trim() ? { agentPreset: existing.metadata.agentPreset.trim() } : {}),
      ...(() => {
        const providerId = existing.metadata?.modelProvider?.trim()
        const modelId = existing.metadata?.modelId?.trim()
        if (providerId === undefined || providerId === '' || modelId === undefined || modelId === '') return {}
        return {
          model: {
            providerId,
            modelId,
            ...(existing.metadata?.modelVariant?.trim() ? { variant: existing.metadata.modelVariant.trim() } : {}),
            ...(existing.metadata?.modelEffort?.trim() ? { effort: existing.metadata.modelEffort.trim() } : {}),
          },
        }
      })(),
    }
  }

  async list(): Promise<readonly AgentInstanceView[]> {
    const discovery = await this.discover()
    const dynamic = discovery.agents
    if (this.registrations === undefined) return dynamic
    const stored = new Map((await this.registrations.listAll()).map(item => [item.id, item]))
    const seen = new Set<string>()
    const merged: AgentInstanceView[] = []
    for (const view of dynamic) {
      seen.add(view.id)
      merged.push(await this.mergedView(view, stored.get(view.id)))
    }
    for (const existing of stored.values()) {
      if (seen.has(existing.id)) continue
      if (discovery.sandboxDiscoveryOk && existing.runtime === 'sandbox') {
        await this.registrations.delete(existing.id)
        continue
      }
      merged.push(this.storedView(existing))
    }
    return merged
  }

  /**
   * Resolve one agent without discovering every sandbox in the tenant.
   *
   * Connector message ingress resolves exactly one bound Secretary Agent on the
   * hot path. Using list() here made every chat message perform a broker list
   * plus health probes for unrelated sandboxes, which could exceed the gateway
   * HTTP timeout and surface as an "aborted" message failure.
   */
  async get(agentId: string): Promise<AgentInstanceView | undefined> {
    let view: AgentInstanceView | undefined
    if (agentId === HOST_OPENCODE_AGENT_ID) {
      view = await this.hostView()
    } else if (agentId.startsWith('sandbox:')) {
      const [, sandboxName, kind] = agentId.split(':')
      if (sandboxName === undefined || kind === undefined || this.broker === undefined) {
        const existing = this.registrations === undefined ? undefined : await this.registrations.get(agentId)
        return existing === undefined ? undefined : this.storedView(existing)
      }
      const sandbox = await this.broker.inspect(sandboxName)
      if (sandbox !== undefined && sandbox.agentRuntime?.kind === kind) {
        view = await this.sandboxView(sandbox)
      }
    } else {
      return undefined
    }
    if (view === undefined) {
      const existing = this.registrations === undefined ? undefined : await this.registrations.get(agentId)
      return existing === undefined ? undefined : this.storedView(existing)
    }
    return await this.mergedView(view)
  }

  async update(agentId: string, input: UpdateAgentRegistrationRequest): Promise<AgentInstanceView | undefined> {
    if (this.registrations === undefined) return undefined
    await this.list()
    const current = await this.registrations.get(agentId)
    if (current === undefined) return undefined
    const metadata: Record<string, string> = { ...(current.metadata ?? {}) }
    if (input.enabled !== undefined) {
      if (input.enabled) delete metadata.userDisabled
      else metadata.userDisabled = 'true'
    }
    if (input.displayName !== undefined) {
      const value = input.displayName?.trim() ?? ''
      if (value === '') delete metadata.displayNameOverride
      else metadata.displayNameOverride = value
    }
    if (input.concurrencyLimit !== undefined) {
      if (input.concurrencyLimit === null) {
        delete metadata.agentConcurrencyLimit
      } else {
        if (!Number.isInteger(input.concurrencyLimit) || input.concurrencyLimit < 1 || input.concurrencyLimit > 64) {
          throw new Error('agent concurrencyLimit must be an integer between 1 and 64')
        }
        metadata.agentConcurrencyLimit = String(input.concurrencyLimit)
      }
    }
    if (input.agentPreset !== undefined) {
      const value = input.agentPreset?.trim() ?? ''
      if (value === '') {
        delete metadata.agentPreset
      } else {
        if (!isDshAcpAgent(current)) {
          throw new Error('agentPreset is only supported for long-lived dsh ACP agents')
        }
        const normalized = normalizeDshAgentPreset(value)
        if (normalized === undefined) {
          throw new Error('dsh agentPreset must be standard or minimal')
        }
        metadata.agentPreset = normalized
      }
    }
    if (input.model !== undefined) {
      if (input.model === null) {
        delete metadata.modelProvider
        delete metadata.modelId
        delete metadata.modelVariant
        delete metadata.modelEffort
      } else {
        const providerId = input.model.providerId.trim()
        const modelId = input.model.modelId.trim()
        if (providerId === '' || modelId === '') throw new Error('agent model providerId and modelId must not be empty')
        if (input.model.routeId?.trim()) metadata.modelRouteId = input.model.routeId.trim()
        else delete metadata.modelRouteId
        metadata.modelProvider = providerId
        metadata.modelId = modelId
        if (input.model.variant?.trim()) metadata.modelVariant = input.model.variant.trim()
        else delete metadata.modelVariant
        if (input.model.effort?.trim()) metadata.modelEffort = input.model.effort.trim()
        else delete metadata.modelEffort
      }
    }
    const { metadata: _previousMetadata, ...base } = current
    await this.registrations.save({
      ...base,
      ...(input.displayName === undefined ? {} : { displayName: input.displayName?.trim() || current.displayName }),
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
      updatedAt: this.now(),
    })
    return (await this.list()).find(agent => agent.id === agentId)
  }

  async refreshHealth(agentId: string): Promise<AgentInstanceView | undefined> {
    this.sandboxHealthCache.delete(agentId)
    return (await this.list()).find(agent => agent.id === agentId)
  }

  private async discover(): Promise<{ readonly agents: readonly AgentInstanceView[]; readonly sandboxDiscoveryOk: boolean }> {
    const host = await this.hostView()
    if (this.broker === undefined) return { agents: [host], sandboxDiscoveryOk: false }
    let sandboxes: readonly SandboxView[]
    try {
      sandboxes = await this.broker.list()
    } catch {
      return { agents: [host], sandboxDiscoveryOk: false }
    }
    const sandboxAgents = await Promise.all(
      sandboxes
        .filter(sandbox => sandbox.agentRuntime !== undefined)
        .map(sandbox => this.sandboxView(sandbox)),
    )
    return { agents: [host, ...sandboxAgents], sandboxDiscoveryOk: true }
  }

  private registrationOf(view: AgentInstanceView, existing: AgentRegistration | undefined): AgentRegistration {
    const now = this.now()
    const driver = this.driverFor(view.kind)
    return {
      id: view.id,
      displayName: view.displayName,
      kind: view.kind,
      adapterId: view.adapterId,
      runtime: view.runtime,
      ...(view.endpoint === undefined ? {} : { endpoint: view.endpoint }),
      ...(view.sandboxName === undefined ? {} : { sandboxName: view.sandboxName }),
      ...(view.workspaceKey === undefined ? {} : { workspaceKey: view.workspaceKey }),
      ...(view.runtime === 'sandbox'
        ? (view.sandboxName === undefined || driver === undefined
            ? {}
            : { credentialRef: driver.credentialRef(view.sandboxName) })
        : { credentialRef: this.host.credentialFile }),
      capabilities: view.capabilities,
      health: view.health,
      enabled: view.enabled,
      ...(view.version === undefined ? {} : { version: view.version }),
      ...(view.detail === undefined ? {} : { detail: view.detail }),
      ...(existing?.metadata === undefined ? {} : { metadata: existing.metadata }),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(view.lastCheckedAt === undefined ? {} : { lastCheckedAt: view.lastCheckedAt }),
      lastSeenAt: now,
    }
  }

  async resolve(agentId: string | undefined): Promise<ResolvedAgentRuntime> {
    if (agentId === undefined || agentId === '' || agentId === HOST_OPENCODE_AGENT_ID) {
      const model = await this.configuredModel(HOST_OPENCODE_AGENT_ID, this.host.model)
      return {
        agentId: HOST_OPENCODE_AGENT_ID,
        agent: await this.hostAdapterWithCredential(),
        workspaceKey: 'host-default',
        workspacePath: this.host.workspacePath,
        ...(model === undefined ? {} : { model }),
      }
    }
    if (agentId.startsWith('sandbox:')) return await this.resolveSandbox(agentId)
    throw new Error(`unknown agent instance: ${agentId}`)
  }

  private async hostAdapterWithCredential(): Promise<OpenCodeAgentAdapter> {
    const { readFile } = await import('node:fs/promises')
    let credential = ''
    try {
      const parsed = JSON.parse(await readFile(this.host.credentialFile, 'utf8')) as { password?: unknown }
      if (typeof parsed.password === 'string') credential = parsed.password
    } catch {
      // Health and task errors will surface the actionable credential problem.
    }
    return new OpenCodeAgentAdapter({
      baseUrl: this.host.endpoint,
      username: this.host.username,
      credential,
    })
  }

  private async hostView(): Promise<AgentInstanceView> {
    const adapter = await this.hostAdapterWithCredential()
    const health = await adapter.health()
    return {
      id: HOST_OPENCODE_AGENT_ID,
      displayName: '本机 OpenCode',
      kind: 'opencode',
      adapterId: 'opencode',
      runtime: 'host',
      endpoint: this.host.endpoint,
      workspaceKey: 'host-default',
      health: health.ok ? 'healthy' : 'unhealthy',
      enabled: health.ok,
      ...(health.version === undefined ? {} : { version: health.version }),
      ...(health.detail === undefined ? {} : { detail: health.detail }),
      capabilities: [...adapter.descriptor.capabilities.values],
      capabilityProfile: deriveHostAgentCapabilityProfile({
        kind: 'opencode',
        healthy: health.ok,
        teamToolsEnabled: this.hostToolHandler !== undefined,
        teamToolsPolicy: 'coordinator',
        checkedAt: health.checkedAt,
      }),
      lastCheckedAt: health.checkedAt,
    }
  }

  private async sandboxView(sandbox: SandboxView): Promise<AgentInstanceView> {
    const runtime = sandbox.agentRuntime
    if (runtime === undefined) throw new Error(`sandbox has no agent runtime: ${sandbox.name}`)
    const id = `sandbox:${sandbox.name}:${runtime.kind}`
    const cache = this.sandboxHealthCache.get(id)
    if (cache !== undefined && Date.now() - cache.checkedAt < 10_000) return cache.view
    const driver = this.driverFor(runtime.kind, sandbox)
    if (driver === undefined || this.broker === undefined) {
      const detail = this.broker === undefined ? 'sandbox broker is not configured' : `unsupported agent runtime kind: ${runtime.kind}`
      const view: AgentInstanceView = {
        id,
        displayName: `${sandbox.name} · ${runtime.kind}`,
        kind: runtime.kind,
        adapterId: runtime.kind,
        runtime: 'sandbox',
        ...(runtime.endpoint === undefined ? {} : { endpoint: runtime.endpoint }),
        sandboxName: sandbox.name,
        workspaceKey: 'workspace',
        health: 'unhealthy',
        enabled: false,
        detail,
        capabilities: [],
      }
      this.sandboxHealthCache.set(id, { checkedAt: Date.now(), view })
      return view
    }
    const model = await this.configuredModel(id)
    const teamToolsPolicy = sandboxTeamToolsPolicy(sandbox)
    const context = {
      sandbox,
      broker: this.broker,
      agentId: id,
      ...(model === undefined ? {} : { model }),
      ...(this.hostToolHandler === undefined || teamToolsPolicy === 'none' ? {} : { hostTools: this.hostToolHandler }),
    }
    const health = sandbox.status === 'running'
      ? await driver.health(context)
      : { ok: false, detail: `sandbox is ${sandbox.status}`, checkedAt: Date.now() }
    const view: AgentInstanceView = {
      id,
      displayName: `${sandbox.name} · ${driver.displayName}`,
      kind: runtime.kind,
      adapterId: runtime.kind,
      runtime: 'sandbox',
      ...(sandbox.agentRole === undefined ? {} : { agentRole: sandbox.agentRole }),
      ...(runtime.endpoint === undefined ? {} : { endpoint: runtime.endpoint }),
      sandboxName: sandbox.name,
      workspaceKey: 'workspace',
      health: health.ok ? 'healthy' : 'unhealthy',
      enabled: health.ok,
      ...(health.version === undefined ? {} : { version: health.version }),
      ...(health.detail === undefined ? {} : { detail: health.detail }),
      capabilities: [...(driver.capabilitiesForRuntime?.(sandbox) ?? driver.capabilities)],
      capabilityProfile: deriveSandboxAgentCapabilityProfile({
        kind: runtime.kind,
        sandbox,
        teamToolsEnabled: this.hostToolHandler !== undefined,
        teamToolsPolicy: sandboxTeamToolsPolicy(sandbox),
        healthy: health.ok,
        ...(health.runtimeCapabilities === undefined ? {} : { runtimeCapabilities: health.runtimeCapabilities }),
        ...(health.checkedAt === undefined ? {} : { checkedAt: health.checkedAt }),
      }),
      ...(health.checkedAt === undefined ? {} : { lastCheckedAt: health.checkedAt }),
    }
    this.sandboxHealthCache.set(id, { checkedAt: Date.now(), view })
    return view
  }

  private async resolveSandbox(agentId: string): Promise<ResolvedAgentRuntime> {
    if (this.broker === undefined) throw new Error('sandbox broker is not configured')
    const [, sandboxName, kind] = agentId.split(':')
    if (sandboxName === undefined || kind === undefined) throw new Error(`invalid sandbox agent id: ${agentId}`)
    const sandbox = await this.broker.inspect(sandboxName)
    if (sandbox === undefined) throw new Error(`sandbox not found: ${sandboxName}`)
    const runtime = sandbox.agentRuntime
    if (runtime === undefined) throw new Error(`sandbox agent runtime is not available: ${sandboxName}`)
    const driver = this.driverFor(kind, sandbox)
    if (driver === undefined || runtime.kind !== kind) throw new Error(`unsupported sandbox agent runtime: ${kind}`)
    // Just-in-time capability renewal: model-proxy health participates in the
    // broker's expiry check and atomically refreshes the sidecar token. This
    // prevents a long-running sandbox from failing its first Chat/Task after
    // the capability TTL elapsed.
    if (sandbox.networkMode === 'model-proxy' || sandbox.networkMode === 'egress-proxy') {
      await this.broker.modelProxyHealth(sandboxName).catch(() => undefined)
    }
    const model = await this.configuredModel(agentId)
    const agentPreset = await this.configuredAgentPreset(agentId)
    const teamToolsPolicy = sandboxTeamToolsPolicy(sandbox)
    const agent = await driver.createAdapter({
      sandbox,
      broker: this.broker,
      agentId,
      ...(model === undefined ? {} : { model }),
      ...(this.hostToolHandler === undefined || teamToolsPolicy === 'none' ? {} : { hostTools: this.hostToolHandler }),
      ...(this.teamToolHandler === undefined || teamToolsPolicy === 'none' ? {} : { teamTools: { handle: this.teamToolHandler } }),
    })
    return {
      agentId,
      agent,
      workspaceKey: 'workspace',
      workspacePath: '/workspace',
      sandboxName,
      ...(model === undefined ? {} : { model }),
      ...(agentPreset === undefined ? {} : { agentPreset }),
    }
  }

  private routingCheck(agent: AgentInstanceView): AgentDiagnosticCheckView {
    if (agent.enabled) return { id: 'enabled', status: 'ok', label: 'agent is enabled for routing' }
    if (agent.disabledByUser === true) {
      return {
        id: 'enabled', status: 'warn', label: 'agent is disabled by user',
        detail: 'Click Enable in Agents to allow routing after the health issue is resolved.',
      }
    }
    return {
      id: 'enabled', status: 'warn', label: 'agent is not routable because health is unhealthy',
      detail: agent.detail ?? 'Fix the Agent endpoint/credential checks, then refresh health.',
    }
  }

  async selectSessionModel(agentId: string, sessionId: string, model: import('@she/protocol').AgentModelRef): Promise<boolean> {
    const resolved = await this.resolveSandbox(agentId)
    if (resolved.agent.selectModel === undefined) return false
    await resolved.agent.selectModel(sessionId, model)
    return true
  }

  async diagnostics(agentId: string): Promise<AgentDiagnosticsView | undefined> {
    const agent = await this.get(agentId)
    if (agent === undefined) return undefined
    return agent.runtime === 'sandbox' ? await this.sandboxDiagnostics(agent) : await this.hostDiagnostics(agent)
  }

  private async sandboxDiagnostics(agent: AgentInstanceView): Promise<AgentDiagnosticsView> {
    if (agent.sandboxName === undefined || this.broker === undefined) {
      return {
        agent,
        credentialAvailable: false,
        models: [],
        checks: [
          { id: 'credential', status: 'fail', label: 'sandbox broker is not configured' },
          this.routingCheck(agent),
        ],
        checkedAt: this.now(),
      }
    }
    const sandbox = await this.broker.inspect(agent.sandboxName)
    if (sandbox?.agentRuntime === undefined) {
      throw new Error(`sandbox agent runtime is not available: ${agent.sandboxName}`)
    }
    const driver = this.driverFor(agent.kind, sandbox)
    if (driver === undefined) {
      return {
        agent,
        credentialAvailable: false,
        models: [],
        checks: [
          { id: 'credential', status: 'fail', label: `unsupported agent runtime kind: ${agent.kind}` },
          this.routingCheck(agent),
        ],
        checkedAt: this.now(),
      }
    }
    const model = await this.configuredModel(agent.id, agent.model)
    const result = await driver.diagnostics({
      sandbox,
      broker: this.broker,
      agent,
      ...(this.hostToolHandler === undefined ? {} : { hostTools: this.hostToolHandler }),
      ...(model === undefined ? {} : { model }),
    })
    const checks: AgentDiagnosticCheckView[] = [...result.checks]
    checks.splice(Math.min(1, checks.length), 0, this.routingCheck(agent))
    if (!result.modelDiscovery && !checks.some(check => check.id === 'models')) {
      checks.push({
        id: 'models',
        status: 'warn',
        label: 'model discovery is not available for this runtime',
        detail: 'The agent uses its sandbox-native default model unless a non-secret SHE model override is configured.',
      })
    }
    const routes = sandbox.modelProxy?.routes ?? []
    const models: AgentModelOptionView[] = result.models.map(model => {
      const routeId = model.routeId
        ?? (model.providerId === 'she-proxy'
          ? (routes.length === 1 ? routes[0]!.id : 'default')
          : model.providerId.startsWith('she-proxy-')
            ? model.providerId.slice('she-proxy-'.length)
            : undefined)
      const route = routeId === undefined ? undefined : routes.find(item => item.id === routeId)
      const metadata = route?.models?.find(item => item.id === model.modelId)
      return {
        ...model,
        ...(routeId === undefined ? {} : { routeId }),
        ...(metadata?.efforts === undefined || metadata.efforts.length === 0 ? {} : { efforts: metadata.efforts }),
      }
    })
    this.appendConfiguredModelCheck(checks, agent, models, result.modelDiscovery, result.supportsModelOverride)
    return {
      agent,
      credentialAvailable: result.credentialAvailable,
      ...(result.info === undefined ? {} : { info: result.info }),
      models,
      checks,
      checkedAt: this.now(),
    }
  }

  private appendConfiguredModelCheck(
    checks: AgentDiagnosticCheckView[],
    agent: AgentInstanceView,
    models: readonly AgentModelOptionView[],
    modelDiscovery: boolean,
    supportsModelOverride: boolean,
  ): void {
    const selectedModel = agent.model ?? (agent.runtime === 'host' ? this.host.model : undefined)
    if (selectedModel === undefined) {
      checks.push({
        id: 'configured_model',
        status: 'warn',
        label: 'no per-agent model override is configured',
        detail: modelDiscovery
          ? 'New sessions fall back to the agent config. Configure auth/models inside the sandbox, or choose a model in Agents diagnostics.'
          : 'New sessions use the sandbox agent default model; model discovery is not available for this runtime.',
      })
      return
    }
    if (!supportsModelOverride) {
      checks.push({
        id: 'configured_model',
        status: 'warn',
        label: `configured model is not applied by this runtime: ${selectedModel.providerId}/${selectedModel.modelId}`,
        detail: 'This command runtime only uses the sandbox-native config; clear the SHE model override or choose an agent runtime that supports model selection.',
      })
      return
    }
    if (!modelDiscovery) {
      checks.push({
        id: 'configured_model',
        status: 'warn',
        label: `configured model uses agent-native override: ${selectedModel.providerId}/${selectedModel.modelId}`,
        detail: 'Model discovery is unavailable; verify the model ID against the sandbox provider configuration.',
      })
      return
    }
    const found = models.some(model => model.providerId === selectedModel.providerId && model.modelId === selectedModel.modelId)
    checks.push({
      id: 'configured_model',
      status: found ? 'ok' : 'warn',
      label: found
        ? `configured model is available: ${selectedModel.providerId}/${selectedModel.modelId}${selectedModel.variant === undefined ? '' : ` · ${selectedModel.variant}`}`
        : `configured model is not listed: ${selectedModel.providerId}/${selectedModel.modelId}`,
      ...(agent.runtime === 'sandbox'
        ? { detail: 'New sandbox AgentSessions use this SHE model selection; existing agent sessions may keep their previous model.' }
        : {}),
    })
  }

  private async hostDiagnostics(agent: AgentInstanceView): Promise<AgentDiagnosticsView> {
    const checks: AgentDiagnosticCheckView[] = []
    let credentialAvailable = false
    let password: string | undefined
    let credentialError: string | undefined
    try {
      const credential = await this.readHostCredential()
      password = credential.password
      credentialAvailable = true
    } catch (error) {
      credentialError = error instanceof Error ? error.message : String(error)
    }
    checks.push({
      id: 'credential',
      status: credentialAvailable ? 'ok' : 'fail',
      label: credentialAvailable ? 'credential reference is readable' : 'credential cannot be read',
      ...(credentialError === undefined ? {} : { detail: credentialError }),
    })
    checks.push({
      id: 'enabled',
      status: agent.enabled ? 'ok' : 'warn',
      label: agent.enabled ? 'agent is enabled for routing' : 'agent is disabled by user',
    })
    let info: Record<string, unknown> | undefined
    const models: AgentModelOptionView[] = []
    try {
      const auth = `Basic ${Buffer.from(`${this.host.username}:${password ?? ''}`, 'utf8').toString('base64')}`
      const response = await fetch(`${this.host.endpoint}/api/info`, {
        headers: { accept: 'application/json', authorization: auth },
        signal: AbortSignal.timeout(5_000),
        redirect: 'error',
      })
      if (!response.ok) throw new Error(`OpenCode HTTP ${String(response.status)}`)
      const body = await response.json() as unknown
      info = typeof body === 'object' && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : {}
      checks.push({ id: 'endpoint', status: 'ok', label: 'OpenCode endpoint is reachable' })
    } catch (error) {
      checks.push({
        id: 'endpoint', status: 'fail', label: 'OpenCode endpoint is not reachable',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
    if (checks.find(check => check.id === 'endpoint')?.status === 'ok') {
      try {
        const auth = `Basic ${Buffer.from(`${this.host.username}:${password ?? ''}`, 'utf8').toString('base64')}`
        const response = await fetch(`${this.host.endpoint}/api/model`, {
          headers: { accept: 'application/json', authorization: auth },
          signal: AbortSignal.timeout(5_000),
          redirect: 'error',
        })
        if (!response.ok) throw new Error(`OpenCode model endpoint HTTP ${String(response.status)}`)
        const body = await response.json() as { data?: readonly Record<string, unknown>[] }
        for (const item of body.data ?? []) {
          if (typeof item.providerID !== 'string' || typeof item.modelID !== 'string') continue
          models.push({
            providerId: item.providerID,
            modelId: item.modelID,
            ...(typeof item.name === 'string' ? { name: item.name } : {}),
            variants: Array.isArray(item.variants)
              ? item.variants.flatMap(variant => {
                  if (typeof variant === 'string') return [variant]
                  if (typeof variant === 'object' && variant !== null && typeof (variant as { id?: unknown }).id === 'string') {
                    return [(variant as { id: string }).id]
                  }
                  return []
                })
              : [],
          })
        }
        checks.push({
          id: 'models',
          status: models.length > 0 ? 'ok' : 'fail',
          label: models.length > 0 ? `${String(models.length)} models are available` : 'no models are available',
        })
      } catch (error) {
        checks.push({
          id: 'models', status: 'fail', label: 'model catalog is unavailable',
          detail: error instanceof Error ? error.message : String(error),
        })
      }
    }
    this.appendConfiguredModelCheck(checks, agent, models, true, true)
    return {
      agent,
      credentialAvailable,
      ...(info === undefined ? {} : { info }),
      models,
      checks,
      checkedAt: this.now(),
    }
  }

  private async readHostCredential(): Promise<SandboxCredential> {
    const { readFile } = await import('node:fs/promises')
    const parsed = JSON.parse(await readFile(this.host.credentialFile, 'utf8')) as { password?: unknown; version?: unknown }
    if (typeof parsed.password !== 'string' || parsed.password === '') {
      throw new Error('host OpenCode credential file has no password')
    }
    return {
      password: parsed.password,
      ...(typeof parsed.version === 'string' ? { version: parsed.version } : {}),
    }
  }
}
