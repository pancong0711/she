/** Shared control-plane driver base for she-agent-runtime.v1 HTTP/UDS sidecars. */

import { RuntimeHttpAdapter, RuntimeHttpClient } from '@she/agent-runtime'
import { SHE_AGENT_RUNTIME_PROTOCOL_VERSION } from '@she/agent-runtime/protocol'
import type { AgentAdapter } from '@she/agent-sdk'
import type {
  AgentDiagnosticCheckView,
  AgentModelOptionView,
  AgentRuntimeClassification,
  SandboxModelProxyAgentConfigView,
  SandboxView,
} from '@she/protocol'
import type {
  SandboxAgentRuntimeDriver,
  SandboxDriverAgentContext,
  SandboxDriverContext,
  SandboxDriverDiagnostics,
  SandboxDriverHealth,
} from './driver.js'
import { createStreamingUnixSocketFetch } from './unix-socket-fetch.js'

export const RUNTIME_SIDECAR_CAPABILITIES = [
  'agent.session.create',
  'agent.session.resume',
  'agent.session.dispose',
  'agent.prompt',
  'agent.cancel',
  'agent.event.stream',
  'agent.status',
  'agent.health',
  'agent.interaction.reply',
] as const

export interface SidecarDriverModelProxyConfig {
  readonly id: string
  readonly fallbackPath: string
  readonly configuredLabel: string
  readonly statusLabel: (status: string) => string
  readonly missingLabel: string
  readonly missingDetail: string
}

export interface SidecarDriverDiagnosticsExtras {
  readonly sandbox: SandboxView
  readonly agentConfig: SandboxModelProxyAgentConfigView | undefined
  readonly capabilities: readonly string[]
  readonly models: readonly AgentModelOptionView[]
}

export interface SidecarDriverProfile {
  readonly kind: string
  readonly displayName: string
  readonly subject: string
  readonly transportBaseUrl: string
  readonly credentialRefPath: string
  readonly credentialPaths: readonly string[]
  readonly credentialAvailableLabel: string
  readonly credentialMissingLabel: string
  readonly credentialMissingDetail: string
  readonly runtimeUnavailableLabel: string
  readonly concurrencyHint: string
  readonly classify: (context: SandboxDriverContext) => AgentRuntimeClassification
  readonly modelProxy?: SidecarDriverModelProxyConfig
  readonly extraDiagnostics?: (input: SidecarDriverDiagnosticsExtras) => {
    readonly checks?: readonly AgentDiagnosticCheckView[]
    readonly info?: Readonly<Record<string, unknown>>
  }
}

export class SidecarSandboxDriver implements SandboxAgentRuntimeDriver {
  readonly kind: string
  readonly displayName: string
  readonly capabilities = RUNTIME_SIDECAR_CAPABILITIES
  protected readonly profile: SidecarDriverProfile

  constructor(profile: SidecarDriverProfile) {
    this.profile = profile
    this.kind = profile.kind
    this.displayName = profile.displayName
  }

  credentialRef(sandboxName: string): string {
    return `sandbox-home:${sandboxName}:${this.profile.credentialRefPath}`
  }

  protected transport(sandbox: SandboxView): { readonly baseUrl: string; readonly fetchImpl?: typeof fetch } {
    const socketPath = sandbox.agentRuntime?.socketPath
    if (socketPath !== undefined && socketPath !== '') {
      return { baseUrl: this.profile.transportBaseUrl, fetchImpl: createStreamingUnixSocketFetch(socketPath) }
    }
    const endpoint = sandbox.agentRuntime?.endpoint
    if (endpoint === undefined || endpoint === '') {
      throw new Error(`${this.profile.subject} sidecar endpoint is not available: ${sandbox.name}`)
    }
    return { baseUrl: endpoint.replace(/\/+$/, '') }
  }

  protected client(sandbox: SandboxView): RuntimeHttpClient {
    const transport = this.transport(sandbox)
    return new RuntimeHttpClient({
      baseUrl: transport.baseUrl,
      ...(transport.fetchImpl === undefined ? {} : { fetchImpl: transport.fetchImpl }),
      timeoutMs: 5_000,
    })
  }

  classify(context: SandboxDriverContext): AgentRuntimeClassification {
    return this.profile.classify(context)
  }

  async health(context: SandboxDriverContext): Promise<SandboxDriverHealth> {
    if (context.sandbox.status !== 'running') return { ok: false, detail: `sandbox is ${context.sandbox.status}`, checkedAt: Date.now() }
    try {
      const health = await this.client(context.sandbox).health()
      if (!health.ok) return { ok: false, detail: `${this.profile.subject} sidecar health check failed`, checkedAt: Date.now() }
      if (health.protocolVersion !== SHE_AGENT_RUNTIME_PROTOCOL_VERSION) {
        return {
          ok: false,
          detail: `${this.profile.subject} sidecar protocol ${health.protocolVersion} is incompatible with ${SHE_AGENT_RUNTIME_PROTOCOL_VERSION}`,
          checkedAt: Date.now(),
        }
      }
      let runtimeCapabilities: readonly string[]
      try {
        runtimeCapabilities = (await this.client(context.sandbox).capabilities()).capabilities
      } catch (error) {
        return {
          ok: false,
          detail: `capability handshake failed: ${error instanceof Error ? error.message : String(error)}`,
          checkedAt: Date.now(),
        }
      }
      return {
        ok: true,
        ...(health.version === undefined ? {} : { version: health.version }),
        ...(health.detail === undefined ? {} : { detail: health.detail }),
        ...(health.pid === undefined ? {} : { pid: health.pid }),
        ...(health.instanceId === undefined ? {} : { instanceId: health.instanceId }),
        ...(health.startedAt === undefined ? {} : { startedAt: health.startedAt }),
        ...(health.transportGeneration === undefined ? {} : { transportGeneration: health.transportGeneration }),
        runtimeCapabilities,
        checkedAt: Date.now(),
      }
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error), checkedAt: Date.now() }
    }
  }

  async createAdapter(context: SandboxDriverContext): Promise<AgentAdapter> {
    const transport = this.transport(context.sandbox)
    return new RuntimeHttpAdapter({
      baseUrl: transport.baseUrl,
      ...(transport.fetchImpl === undefined ? {} : { fetchImpl: transport.fetchImpl }),
      ...(context.agentId === undefined ? {} : { agentId: context.agentId }),
      ...(context.hostTools === undefined ? {} : { hostTools: context.hostTools }),
    })
  }

  async diagnostics(context: SandboxDriverAgentContext): Promise<SandboxDriverDiagnostics> {
    const checks: AgentDiagnosticCheckView[] = []
    let credentialAvailable = false
    try {
      const authCheck = await context.broker.exec(context.sandbox.name, {
        command: ['sh', '-lc', this.profile.credentialPaths.map(path => `test -d ${path}`).join(' || ')],
        cwd: '/workspace',
        timeoutMs: 5_000,
      })
      credentialAvailable = authCheck.exitCode === 0
      checks.push({
        id: 'credential',
        status: credentialAvailable ? 'ok' : 'warn',
        label: credentialAvailable ? this.profile.credentialAvailableLabel : this.profile.credentialMissingLabel,
        ...(credentialAvailable ? {} : { detail: this.profile.credentialMissingDetail }),
      })
    } catch (error) {
      checks.push({
        id: 'credential',
        status: 'warn',
        label: `${this.profile.subject} auth directory could not be checked`,
        detail: error instanceof Error ? error.message : String(error),
      })
    }
    const agentConfig = context.sandbox.modelProxy?.agentConfig
    if (this.profile.modelProxy !== undefined) {
      const proxy = this.profile.modelProxy
      if (agentConfig !== undefined) {
        const managed = agentConfig.status === 'configured' || agentConfig.status === 'merged'
        checks.push({
          id: proxy.id,
          status: managed ? 'ok' : 'warn',
          label: managed ? proxy.configuredLabel : proxy.statusLabel(agentConfig.status),
          detail: `${agentConfig.path ?? proxy.fallbackPath}: ${agentConfig.detail ?? 'managed she-proxy provider'}`,
        })
      } else if (context.sandbox.networkMode === 'model-proxy') {
        checks.push({
          id: proxy.id,
          status: 'warn',
          label: proxy.missingLabel,
          detail: proxy.missingDetail,
        })
      }
    }
    const health = await this.health(context)
    checks.push({
      id: 'runtime',
      status: health.ok ? 'ok' : 'fail',
      label: health.ok ? `${this.profile.subject} sidecar is reachable` : this.profile.runtimeUnavailableLabel,
      ...(health.detail === undefined ? {} : { detail: health.detail }),
    })
    let capabilities: readonly string[] = []
    if (health.ok) {
      try {
        capabilities = (await this.client(context.sandbox).capabilities()).capabilities
      } catch {
        capabilities = []
      }
    }
    let models: readonly AgentModelOptionView[] = []
    if (health.ok) {
      try {
        models = await this.client(context.sandbox).listModels()
        checks.push({
          id: 'models',
          status: models.length > 0 ? 'ok' : 'warn',
          label: models.length > 0
            ? `${String(models.length)} ${this.profile.subject} models are available`
            : `${this.profile.subject} model discovery returned no models`,
        })
      } catch (error) {
        checks.push({
          id: 'models',
          status: 'warn',
          label: `${this.profile.subject} model discovery is unavailable`,
          detail: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const teamToolsAvailable = capabilities.includes('tools.host-mediated')
    const concurrentPrompts = capabilities.includes('prompt.concurrent')
    checks.push({
      id: 'team-tools',
      status: teamToolsAvailable ? 'ok' : 'warn',
      label: teamToolsAvailable
        ? `host-mediated Team MCP tools are configured by the ${this.profile.subject} sidecar`
        : `${this.profile.subject} sidecar did not advertise host-mediated Team MCP tools`,
    })
    checks.push({
      id: 'prompt-concurrency',
      status: concurrentPrompts ? 'ok' : 'warn',
      label: concurrentPrompts
        ? `${this.profile.subject} ACP sidecar supports concurrent prompts across sessions`
        : `${this.profile.subject} sidecar is serialized to one active prompt (${this.profile.concurrencyHint})`,
    })
    const extras = this.profile.extraDiagnostics?.({
      sandbox: context.sandbox,
      agentConfig,
      capabilities,
      models,
    })
    if (extras?.checks !== undefined) checks.push(...extras.checks)
    return {
      credentialAvailable,
      checks,
      models,
      modelDiscovery: models.length > 0,
      supportsModelOverride: capabilities.includes('models.prompt-override'),
      info: {
        adapter: this.profile.kind,
        runtime: 'she-runtime-sidecar',
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        ...(health.version === undefined ? {} : { version: health.version }),
        ...(health.pid === undefined ? {} : { pid: health.pid }),
        ...(health.instanceId === undefined ? {} : { instanceId: health.instanceId }),
        ...(health.transportGeneration === undefined ? {} : { transportGeneration: health.transportGeneration }),
        ...(agentConfig === undefined ? {} : {
          modelProxyStatus: agentConfig.status,
          ...(agentConfig.path === undefined ? {} : { modelProxyPath: agentConfig.path }),
        }),
        ...(extras?.info ?? {}),
      },
    }
  }
}
