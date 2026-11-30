/** Resolve host and sandbox agent instances into live AgentAdapter runtimes. */

import { OpenCodeAgentAdapter } from '@she/agent-opencode'
import type { SandboxBrokerClient } from '@she/client'
import type { AgentInstanceView, AgentModelRef, SandboxView, UpdateAgentRegistrationRequest } from '@she/protocol'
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
  readonly agent: OpenCodeAgentAdapter
  readonly workspaceKey: string
  readonly workspacePath: string
  readonly sandboxName?: string
  readonly model?: AgentModelRef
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
      const next: AgentInstanceView = {
        ...view,
        ...(displayName === undefined || displayName === '' ? {} : { displayName }),
        enabled: userDisabled ? false : view.enabled,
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
        ? (view.sandboxName === undefined ? {} : { credentialRef: `sandbox-exec:${view.sandboxName}:${SANDBOX_CREDENTIAL_PATH}` })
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
      return {
        agentId: HOST_OPENCODE_AGENT_ID,
        agent: await this.hostAdapterWithCredential(),
        workspaceKey: 'host-default',
        workspacePath: this.host.workspacePath,
        ...(this.host.model === undefined ? {} : { model: this.host.model }),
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
    if (runtime.endpoint !== undefined && sandbox.status === 'running') {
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
    } else if (runtime.endpoint === undefined) {
      detail = 'agent port is not published yet'
    }
    const view: AgentInstanceView = {
      id,
      displayName: `${sandbox.name} · ${runtime.kind === 'opencode' ? 'OpenCode' : runtime.kind}`,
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
      capabilities: ['agent.session.create', 'agent.session.resume', 'agent.prompt', 'agent.event.stream', 'agent.status', 'agent.health'],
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
    if (runtime === undefined || runtime.endpoint === undefined) {
      throw new Error(`sandbox agent endpoint is not available: ${sandboxName}`)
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
      ...(this.host.model === undefined ? {} : { model: this.host.model }),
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
