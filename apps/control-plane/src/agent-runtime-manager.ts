/** Resolve host and sandbox agent instances into live AgentAdapter runtimes. */

import { OpenCodeAgentAdapter } from '@she/agent-opencode'
import { QwenCodeAgentAdapter } from '@she/agent-qwen-code'
import type { SandboxBrokerClient } from '@she/client'
import type { AgentDiagnosticCheckView, AgentDiagnosticsView, AgentInstanceView, AgentModelOptionView, AgentModelRef, SandboxView, UpdateAgentRegistrationRequest } from '@she/protocol'
import type { AgentRegistration, AgentRegistrationRepository } from '@she/core'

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
  readonly agent: OpenCodeAgentAdapter | QwenCodeAgentAdapter
  readonly workspaceKey: string
  readonly workspacePath: string
  readonly sandboxName?: string
  readonly model?: AgentModelRef
  /** Sandbox agents use their in-container OpenCode config instead of host model. */
  readonly ignoreDefaultModel?: boolean
}

interface SandboxCredential {
  readonly password: string
  readonly version?: string
}

const SANDBOX_CREDENTIAL_PATH = '/home/agent/.local/state/opencode/service.json'

export class AgentRuntimeManager {
  private readonly sandboxHealthCache = new Map<string, { readonly checkedAt: number; readonly view: AgentInstanceView }>()

  constructor(
    private readonly host: HostAgentRuntimeConfig,
    private readonly broker: SandboxBrokerClient | undefined,
    private readonly registrations?: AgentRegistrationRepository,
    private readonly now: () => number = Date.now,
  ) {}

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
    const dynamic = await this.discover()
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
        ...(model === undefined ? {} : { model }),
      }
      merged.push(next)
      await this.registrations.save(this.registrationOf(next, existing))
    }
    for (const existing of stored.values()) {
      if (seen.has(existing.id)) continue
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
      })
    }
    return merged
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
      ...(input.displayName === undefined
        ? {}
        : { displayName: input.displayName?.trim() || current.displayName }),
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

  private async discover(): Promise<readonly AgentInstanceView[]> {
    const host = await this.hostView()
    if (this.broker === undefined) return [host]
    let sandboxes: readonly SandboxView[]
    try {
      sandboxes = await this.broker.list()
    } catch {
      return [host]
    }
    const sandboxAgents = await Promise.all(
      sandboxes
        .filter(sandbox => sandbox.agentRuntime !== undefined)
        .map(sandbox => this.sandboxView(sandbox)),
    )
    return [host, ...sandboxAgents]
  }

  private registrationOf(view: AgentInstanceView, existing: AgentRegistration | undefined): AgentRegistration {
    const now = this.now()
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
        ? (view.sandboxName === undefined
            ? {}
            : {
                credentialRef: view.kind === 'qwen-code'
                  ? `sandbox-home:${view.sandboxName}:/home/agent/.qwen`
                  : `sandbox-exec:${view.sandboxName}:${SANDBOX_CREDENTIAL_PATH}`,
              })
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
      lastCheckedAt: health.checkedAt,
    }
  }

  private qwenAdapter(sandboxName: string, model?: AgentModelRef): QwenCodeAgentAdapter {
    if (this.broker === undefined) throw new Error('sandbox broker is not configured')
    const broker = this.broker
    return new QwenCodeAgentAdapter({
      exec: async request => await broker.exec(sandboxName, request),
      ...(model === undefined ? {} : { model }),
    })
  }

  private async sandboxView(sandbox: SandboxView): Promise<AgentInstanceView> {
    const runtime = sandbox.agentRuntime
    if (runtime === undefined) throw new Error(`sandbox has no agent runtime: ${sandbox.name}`)
    const id = `sandbox:${sandbox.name}:${runtime.kind}`
    const cache = this.sandboxHealthCache.get(id)
    if (cache !== undefined && Date.now() - cache.checkedAt < 10_000) return cache.view
    let health: AgentInstanceView['health'] = sandbox.status === 'running' ? 'unknown' : 'unhealthy'
    let detail: string | undefined
    let version: string | undefined
    let lastCheckedAt: number | undefined
    let capabilities: readonly string[] = ['agent.session.create', 'agent.session.resume', 'agent.prompt', 'agent.event.stream', 'agent.status', 'agent.health']

    if (sandbox.status === 'running' && runtime.kind === 'qwen-code') {
      const adapter = this.qwenAdapter(sandbox.name)
      const result = await adapter.health()
      health = result.ok ? 'healthy' : 'unhealthy'
      detail = result.detail
      version = result.version
      lastCheckedAt = result.checkedAt
      capabilities = [...adapter.descriptor.capabilities.values]
    } else if (runtime.endpoint !== undefined && sandbox.status === 'running') {
      try {
        const credential = await this.readSandboxCredential(sandbox.name)
        const response = await fetch(`${runtime.endpoint}${runtime.healthPath ?? '/api/info'}`, {
          headers: {
            accept: 'application/json',
            authorization: `Basic ${Buffer.from(`opencode:${credential.password}`, 'utf8').toString('base64')}`,
          },
          signal: AbortSignal.timeout(3_000),
          redirect: 'error',
        })
        if (response.ok) {
          const info = await response.json().catch(() => undefined) as { version?: unknown } | undefined
          health = 'healthy'
          if (typeof info?.version === 'string') version = info.version
          else if (credential.version !== undefined) version = credential.version
        } else {
          health = response.status === 401 ? 'unhealthy' : 'degraded'
          detail = response.status === 401
            ? 'OpenCode authentication failed'
            : `OpenCode HTTP ${String(response.status)}`
        }
      } catch (error) {
        detail = error instanceof Error ? error.message : String(error)
      }
      lastCheckedAt = Date.now()
    } else if (runtime.endpoint === undefined && runtime.mode !== 'command') {
      detail = 'agent port is not published yet'
    }
    const displayName = runtime.kind === 'qwen-code'
      ? `${sandbox.name} · Qwen Code`
      : `${sandbox.name} · ${runtime.kind === 'opencode' ? 'OpenCode' : runtime.kind}`
    const view: AgentInstanceView = {
      id,
      displayName,
      kind: runtime.kind,
      adapterId: runtime.kind,
      runtime: 'sandbox',
      ...(runtime.endpoint === undefined ? {} : { endpoint: runtime.endpoint }),
      sandboxName: sandbox.name,
      workspaceKey: 'workspace',
      health,
      enabled: health === 'healthy',
      ...(version === undefined ? {} : { version }),
      ...(detail === undefined ? {} : { detail }),
      capabilities,
      ...(lastCheckedAt === undefined ? {} : { lastCheckedAt }),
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
    const model = await this.configuredModel(agentId)
    if (runtime.kind === 'qwen-code') {
      return {
        agentId,
        agent: this.qwenAdapter(sandboxName, model),
        workspaceKey: 'workspace',
        workspacePath: '/workspace',
        sandboxName,
        ...(model === undefined ? {} : { model }),
      }
    }
    if (runtime.kind !== 'opencode' || runtime.endpoint === undefined) {
      throw new Error(`unsupported sandbox agent runtime: ${runtime.kind}`)
    }
    const credential = await this.readSandboxCredential(sandboxName)
    return {
      agentId,
      agent: new OpenCodeAgentAdapter({
        baseUrl: runtime.endpoint,
        username: 'opencode',
        credential: credential.password,
      }),
      workspaceKey: 'workspace',
      workspacePath: '/workspace',
      sandboxName,
      ...(model === undefined ? { ignoreDefaultModel: true } : { model }),
    }
  }

  async diagnostics(agentId: string): Promise<AgentDiagnosticsView | undefined> {
    const agent = await this.get(agentId)
    if (agent === undefined) return undefined
    if (agent.runtime === 'sandbox' && agent.kind === 'qwen-code') return await this.qwenDiagnostics(agent)
    const checks: AgentDiagnosticCheckView[] = []
    let credentialAvailable = false
    let password: string | undefined
    let endpoint = agent.endpoint
    let credentialError: string | undefined
    try {
      if (agent.runtime === 'sandbox') {
        if (agent.sandboxName === undefined || this.broker === undefined) throw new Error('sandbox broker is not configured')
        const sandbox = await this.broker.inspect(agent.sandboxName)
        endpoint = sandbox?.agentRuntime?.endpoint ?? endpoint
        const credential = await this.readSandboxCredential(agent.sandboxName)
        password = credential.password
        credentialAvailable = true
      } else {
        const credential = await this.readHostCredential()
        password = credential.password
        credentialAvailable = true
      }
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
    if (endpoint !== undefined && password !== undefined) {
      try {
        const auth = `Basic ${Buffer.from(`opencode:${password}`, 'utf8').toString('base64')}`
        const infoResponse = await fetch(`${endpoint}/api/info`, {
          headers: { accept: 'application/json', authorization: auth },
          signal: AbortSignal.timeout(5_000),
          redirect: 'error',
        })
        if (!infoResponse.ok) throw new Error(`OpenCode HTTP ${String(infoResponse.status)}`)
        const body = await infoResponse.json() as unknown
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
          const auth = `Basic ${Buffer.from(`opencode:${password}`, 'utf8').toString('base64')}`
          const response = await fetch(`${endpoint}/api/model`, {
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
            ...(models.length === 0 ? { detail: 'Configure an OpenCode provider/auth inside the sandbox home, then restart the agent service.' } : {}),
          })
        } catch (error) {
          checks.push({
            id: 'models', status: 'fail', label: 'model catalog is unavailable',
            detail: error instanceof Error ? error.message : String(error),
          })
        }
      }
    } else {
      checks.push({ id: 'endpoint', status: 'fail', label: 'agent endpoint is unavailable' })
    }
    const selectedModel = agent.model ?? (agent.runtime === 'host' ? this.host.model : undefined)
    if (selectedModel !== undefined) {
      const found = models.some(model => model.providerId === selectedModel.providerId && model.modelId === selectedModel.modelId)
      checks.push({
        id: 'configured_model',
        status: found ? 'ok' : 'warn',
        label: found
          ? `configured model is available: ${selectedModel.providerId}/${selectedModel.modelId}${selectedModel.variant === undefined ? '' : ` · ${selectedModel.variant}`}`
          : `configured model is not listed: ${selectedModel.providerId}/${selectedModel.modelId}`,
        ...(agent.runtime === 'sandbox'
          ? { detail: 'New sandbox AgentSessions use this SHE model selection; existing OpenCode sessions may keep their previous model.' }
          : {}),
      })
    } else if (agent.runtime === 'sandbox') {
      checks.push({
        id: 'configured_model',
        status: 'warn',
        label: 'no per-agent model override is configured',
        detail: 'New sessions fall back to the sandbox OpenCode config. Configure auth/models inside the sandbox, or choose a model in Agents diagnostics.',
      })
    }
    return {
      agent,
      credentialAvailable,
      ...(info === undefined ? {} : { info }),
      models,
      checks,
      checkedAt: this.now(),
    }
  }

  private async qwenDiagnostics(agent: AgentInstanceView): Promise<AgentDiagnosticsView> {
    const checks: AgentDiagnosticCheckView[] = []
    if (agent.sandboxName === undefined || this.broker === undefined) {
      checks.push({ id: 'runtime', status: 'fail', label: 'sandbox broker is not configured' })
      return { agent, credentialAvailable: false, models: [], checks, checkedAt: this.now() }
    }
    const adapter = this.qwenAdapter(agent.sandboxName, agent.model)
    const health = await adapter.health()
    checks.push({
      id: 'runtime',
      status: health.ok ? 'ok' : 'fail',
      label: health.ok ? 'Qwen Code CLI is available' : 'Qwen Code CLI is unavailable',
      ...(health.detail === undefined ? {} : { detail: health.detail }),
    })
    checks.push({
      id: 'enabled',
      status: agent.enabled ? 'ok' : 'warn',
      label: agent.enabled ? 'agent is enabled for routing' : 'agent is disabled by user',
    })
    let credentialAvailable = false
    try {
      const authCheck = await this.broker.exec(agent.sandboxName, {
        command: ['sh', '-lc', 'test -d /home/agent/.qwen || test -d /home/agent/.config/qwen'],
        cwd: '/workspace',
        timeoutMs: 5_000,
      })
      credentialAvailable = authCheck.exitCode === 0
      checks.push({
        id: 'credential',
        status: credentialAvailable ? 'ok' : 'warn',
        label: credentialAvailable ? 'Qwen Code auth directory is present' : 'Qwen Code auth has not been configured',
        ...(credentialAvailable ? {} : { detail: 'Run Qwen Code auth inside the sandbox; SHE never reads provider secret values.' }),
      })
    } catch (error) {
      checks.push({
        id: 'credential', status: 'warn', label: 'Qwen Code auth could not be checked',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
    checks.push({
      id: 'models',
      status: 'warn',
      label: 'Qwen Code model discovery is not implemented',
      detail: 'New sessions use Qwen Code defaults inside the sandbox. Non-secret SHE model override can be set but is not verified against a catalog.',
    })
    const selectedModel = agent.model
    if (selectedModel !== undefined) {
      checks.push({
        id: 'configured_model',
        status: 'warn',
        label: `configured model uses --model: ${selectedModel.providerId}/${selectedModel.modelId}`,
        detail: 'Qwen Code model discovery is unavailable; verify the model ID against the sandbox auth/provider configuration.',
      })
    } else {
      checks.push({
        id: 'configured_model',
        status: 'warn',
        label: 'no per-agent model override is configured',
        detail: 'New sessions use the sandbox Qwen Code default model.',
      })
    }
    return {
      agent,
      credentialAvailable,
      info: { adapter: 'qwen-code', ...(health.version === undefined ? {} : { version: health.version }), runtime: 'command' },
      models: [],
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

  async readSandboxCredential(sandboxName: string): Promise<SandboxCredential> {
    if (this.broker === undefined) throw new Error('sandbox broker is not configured')
    const result = await this.broker.exec(sandboxName, {
      command: ['sh', '-lc', `test -f ${SANDBOX_CREDENTIAL_PATH} && cat ${SANDBOX_CREDENTIAL_PATH}`],
      cwd: '/workspace',
      timeoutMs: 5_000,
    })
    if (result.exitCode !== 0) {
      throw new Error(`OpenCode credential is not available yet in ${sandboxName}: ${result.stderr.trim() || `exit ${String(result.exitCode)}`}`)
    }
    const parsed = JSON.parse(result.stdout) as { password?: unknown; version?: unknown }
    if (typeof parsed.password !== 'string' || parsed.password === '') {
      throw new Error(`OpenCode service credential is invalid in ${sandboxName}`)
    }
    return {
      password: parsed.password,
      ...(typeof parsed.version === 'string' ? { version: parsed.version } : {}),
    }
  }
}
