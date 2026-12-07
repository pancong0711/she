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
  AgentRuntimeClassification,
  SandboxView,
  UpdateAgentRegistrationRequest,
} from '@she/protocol'
import type { AgentRegistration, AgentRegistrationRepository } from '@she/core'
import {
  DshSandboxDriver,
  OpenCodeSandboxDriver,
  QoderSandboxDriver,
  QwenCode0SidecarSandboxDriver,
  QwenCodeSandboxDriver,
  type SandboxAgentRuntimeDriver,
} from './agent-runtime/index.js'

export const HOST_OPENCODE_AGENT_ID = 'host:opencode-default'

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
  /** Sandbox agents use their in-container agent config instead of host model. */
  readonly ignoreDefaultModel?: boolean
}

interface SandboxCredential {
  readonly password: string
  readonly version?: string
}

const CLASSIFICATION_METADATA_KEY = 'securityClassification'

function classificationFromMetadata(metadata: Readonly<Record<string, string>> | undefined): AgentRuntimeClassification | undefined {
  const raw = metadata?.[CLASSIFICATION_METADATA_KEY]
  if (raw === undefined || raw === '') return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    const runtimeClass = record.runtimeClass
    const authMode = record.authMode
    const credentialBoundary = record.credentialBoundary
    if (
      (runtimeClass !== 'managed' && runtimeClass !== 'custom' && runtimeClass !== 'remote')
      || (authMode !== 'host-model-proxy' && authMode !== 'host-token-broker' && authMode !== 'sandbox-native-account' && authMode !== 'remote-managed' && authMode !== 'none')
      || (credentialBoundary !== 'host-only' && credentialBoundary !== 'short-lived-token-in-sandbox' && credentialBoundary !== 'long-lived-secret-in-sandbox' && credentialBoundary !== 'none')
      || typeof record.requiresUserLogin !== 'boolean'
    ) return undefined
    return {
      runtimeClass,
      authMode,
      credentialBoundary,
      requiresUserLogin: record.requiresUserLogin,
      ...(typeof record.detail === 'string' && record.detail !== '' ? { detail: record.detail } : {}),
    }
  } catch {
    return undefined
  }
}

export class AgentRuntimeManager {
  private hostTools: AgentHostToolHandler | undefined
  private readonly sandboxHealthCache = new Map<string, { readonly checkedAt: number; readonly view: AgentInstanceView }>()
  private readonly sandboxDrivers: ReadonlyMap<string, SandboxAgentRuntimeDriver>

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

  async list(): Promise<readonly AgentInstanceView[]> {
    const discovery = await this.discover()
    const dynamic = discovery.agents
    if (this.registrations === undefined) return dynamic
    const stored = new Map((await this.registrations.listAll()).map(item => [item.id, item]))
    const seen = new Set<string>()
    const merged: AgentInstanceView[] = []
    for (const view of dynamic) {
      seen.add(view.id)
      const existing = stored.get(view.id)
      const userDisabled = existing?.metadata?.userDisabled === 'true'
      const displayName = existing?.metadata?.displayNameOverride?.trim()
      const model = await this.configuredModel(view.id, view.model)
      const next: AgentInstanceView = {
        ...view,
        ...(displayName === undefined || displayName === '' ? {} : { displayName }),
        enabled: userDisabled ? false : view.enabled,
        ...(userDisabled ? { disabledByUser: true } : {}),
        ...(model === undefined ? {} : { model }),
      }
      merged.push(next)
      await this.registrations.save(this.registrationOf(next, existing))
    }
    for (const existing of stored.values()) {
      if (seen.has(existing.id)) continue
      if (discovery.sandboxDiscoveryOk && existing.runtime === 'sandbox') {
        await this.registrations.delete(existing.id)
        continue
      }
      merged.push({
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
        ...(existing.classification !== undefined
          ? { classification: existing.classification }
          : (classificationFromMetadata(existing.metadata) === undefined ? {} : { classification: classificationFromMetadata(existing.metadata)! })),
      })
    }
    return merged
  }

  /** Installed after task/team services are initialized; avoids a circular construction dependency. */
  setHostToolHandler(handler: AgentHostToolHandler | undefined): void {
    this.hostTools = handler
  }

  async get(agentId: string): Promise<AgentInstanceView | undefined> {
    return (await this.list()).find(agent => agent.id === agentId)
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
    const driver = this.sandboxDrivers.get(view.kind)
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
      ...(() => {
        const metadata: Record<string, string> = { ...(existing?.metadata ?? {}) }
        if (view.classification === undefined) delete metadata[CLASSIFICATION_METADATA_KEY]
        else metadata[CLASSIFICATION_METADATA_KEY] = JSON.stringify(view.classification)
        return Object.keys(metadata).length === 0 ? {} : { metadata }
      })(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(view.lastCheckedAt === undefined ? {} : { lastCheckedAt: view.lastCheckedAt }),
      ...(view.classification === undefined ? {} : { classification: view.classification }),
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
      classification: {
        runtimeClass: 'managed',
        authMode: 'host-model-proxy',
        credentialBoundary: 'host-only',
        requiresUserLogin: false,
        detail: 'Host OpenCode runtime credentials stay on the host and are not exposed to sandboxes.',
      },
      lastCheckedAt: health.checkedAt,
    }
  }

  private async sandboxView(sandbox: SandboxView): Promise<AgentInstanceView> {
    const runtime = sandbox.agentRuntime
    if (runtime === undefined) throw new Error(`sandbox has no agent runtime: ${sandbox.name}`)
    const id = `sandbox:${sandbox.name}:${runtime.kind}`
    const cache = this.sandboxHealthCache.get(id)
    if (cache !== undefined && Date.now() - cache.checkedAt < 10_000) return cache.view
    const driver = this.sandboxDrivers.get(runtime.kind)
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
        classification: {
          runtimeClass: 'custom',
          authMode: 'none',
          credentialBoundary: 'none',
          requiresUserLogin: false,
          detail: 'Unsupported sandbox runtime; no credential or routing classification is available.',
        },
      }
      this.sandboxHealthCache.set(id, { checkedAt: Date.now(), view })
      return view
    }
    const model = await this.configuredModel(id)
    const context = {
      sandbox,
      broker: this.broker,
      agentId: id,
      ...(model === undefined ? {} : { model }),
      ...(this.hostTools === undefined ? {} : { hostTools: this.hostTools }),
    }
    const health = sandbox.status === 'running'
      ? await driver.health(context)
      : { ok: false, detail: `sandbox is ${sandbox.status}`, checkedAt: Date.now() }
    const classification = driver.classify(context)
    const view: AgentInstanceView = {
      id,
      displayName: `${sandbox.name} · ${driver.displayName}`,
      kind: runtime.kind,
      adapterId: runtime.kind,
      runtime: 'sandbox',
      ...(runtime.endpoint === undefined ? {} : { endpoint: runtime.endpoint }),
      sandboxName: sandbox.name,
      workspaceKey: 'workspace',
      health: health.ok ? 'healthy' : 'unhealthy',
      enabled: health.ok,
      ...(health.version === undefined ? {} : { version: health.version }),
      ...(health.detail === undefined ? {} : { detail: health.detail }),
      capabilities: [...driver.capabilities],
      classification,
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
    const driver = this.sandboxDrivers.get(kind)
    if (driver === undefined || runtime.kind !== kind) throw new Error(`unsupported sandbox agent runtime: ${kind}`)
    // Just-in-time capability renewal: model-proxy health participates in the
    // broker's expiry check and atomically refreshes the sidecar token. This
    // prevents a long-running sandbox from failing its first Chat/Task after
    // the capability TTL elapsed.
    if (sandbox.networkMode === 'model-proxy') {
      await this.broker.modelProxyHealth(sandboxName).catch(() => undefined)
    }
    const model = await this.configuredModel(agentId)
    const agent = await driver.createAdapter({
      sandbox,
      broker: this.broker,
      agentId,
      ...(model === undefined ? {} : { model }),
      ...(this.hostTools === undefined ? {} : { hostTools: this.hostTools }),
    })
    return {
      agentId,
      agent,
      workspaceKey: 'workspace',
      workspacePath: '/workspace',
      sandboxName,
      ...(model === undefined ? {} : { model }),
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
    const driver = this.sandboxDrivers.get(agent.kind)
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
    this.appendConfiguredModelCheck(checks, agent, result.models, result.modelDiscovery, result.supportsModelOverride)
    return {
      agent,
      credentialAvailable: result.credentialAvailable,
      ...(result.info === undefined ? {} : { info: result.info }),
      models: result.models,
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
