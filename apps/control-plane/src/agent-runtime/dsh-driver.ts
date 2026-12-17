/** dsh ACP sidecar sandbox driver (she-agent-runtime.v1). */

import { RuntimeHttpAdapter, RuntimeHttpClient } from '@she/agent-runtime'
import { SHE_AGENT_RUNTIME_PROTOCOL_VERSION } from '@she/agent-runtime/protocol'
import type { AgentAdapter } from '@she/agent-sdk'
import type { AgentDiagnosticCheckView, AgentModelOptionView, AgentRuntimeClassification, SandboxView } from '@she/protocol'
import type {
  SandboxAgentRuntimeDriver,
  SandboxDriverAgentContext,
  SandboxDriverContext,
  SandboxDriverDiagnostics,
  SandboxDriverHealth,
} from './driver.js'
import { createStreamingUnixSocketFetch } from './unix-socket-fetch.js'

export const DSH_CAPABILITIES = [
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

export class DshSandboxDriver implements SandboxAgentRuntimeDriver {
  readonly kind = 'dsh'
  readonly displayName = 'dsh (ACP)'
  readonly capabilities = DSH_CAPABILITIES

  credentialRef(sandboxName: string): string {
    return `sandbox-home:${sandboxName}:/home/agent/.dsh`
  }

  private transport(sandbox: SandboxView): { readonly baseUrl: string; readonly fetchImpl?: typeof fetch } {
    const socketPath = sandbox.agentRuntime?.socketPath
    if (socketPath !== undefined && socketPath !== '') {
      return { baseUrl: 'http://she-dsh-sidecar', fetchImpl: createStreamingUnixSocketFetch(socketPath) }
    }
    const endpoint = sandbox.agentRuntime?.endpoint
    if (endpoint === undefined || endpoint === '') throw new Error(`dsh sidecar endpoint is not available: ${sandbox.name}`)
    return { baseUrl: endpoint.replace(/\/+$/, '') }
  }

  private client(sandbox: SandboxView): RuntimeHttpClient {
    const transport = this.transport(sandbox)
    return new RuntimeHttpClient({
      baseUrl: transport.baseUrl,
      ...(transport.fetchImpl === undefined ? {} : { fetchImpl: transport.fetchImpl }),
      timeoutMs: 5_000,
    })
  }

  classify(context: SandboxDriverContext): AgentRuntimeClassification {
    if (context.sandbox.networkMode === 'model-proxy') {
      return {
        runtimeClass: 'managed',
        authMode: 'host-model-proxy',
        credentialBoundary: 'host-only',
        requiresUserLogin: false,
        detail: 'dsh ACP model calls are routed through the SHE host-side model proxy capability.',
      }
    }
    return {
      runtimeClass: 'custom',
      authMode: 'sandbox-native-account',
      credentialBoundary: 'long-lived-secret-in-sandbox',
      requiresUserLogin: true,
      detail: 'dsh uses sandbox-native account/provider authentication; SHE cannot audit every model call.',
    }
  }

  async health(context: SandboxDriverContext): Promise<SandboxDriverHealth> {
    if (context.sandbox.status !== 'running') return { ok: false, detail: `sandbox is ${context.sandbox.status}`, checkedAt: Date.now() }
    try {
      const health = await this.client(context.sandbox).health()
      if (!health.ok) return { ok: false, detail: health.detail ?? 'dsh sidecar health check failed', checkedAt: Date.now() }
      if (health.protocolVersion !== SHE_AGENT_RUNTIME_PROTOCOL_VERSION) {
        return {
          ok: false,
          detail: `dsh sidecar protocol ${health.protocolVersion} is incompatible with ${SHE_AGENT_RUNTIME_PROTOCOL_VERSION}`,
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
      const profileCheck = await context.broker.exec(context.sandbox.name, {
        command: ['sh', '-lc', 'test -d /home/agent/.dsh/profiles/acp || test -d /home/agent/.dsh/profiles/acp-minimal || test -d /home/agent/.dsh'],
        cwd: '/workspace',
        timeoutMs: 5_000,
      })
      credentialAvailable = profileCheck.exitCode === 0
      checks.push({
        id: 'credential',
        status: credentialAvailable ? 'ok' : 'warn',
        label: credentialAvailable ? 'dsh ACP home/profile is present' : 'dsh home/profile has not been initialized',
        ...(credentialAvailable ? {} : { detail: 'The sidecar initializes the ACP profile on first health check; run it once inside the sandbox and configure provider auth.' }),
      })
    } catch (error) {
      checks.push({
        id: 'credential', status: 'warn', label: 'dsh profile could not be checked',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
    const agentConfig = context.sandbox.modelProxy?.agentConfig
    if (agentConfig !== undefined) {
      const managed = agentConfig.status === 'configured' || agentConfig.status === 'merged'
      checks.push({
        id: 'profile-patch',
        status: managed ? 'ok' : 'warn',
        label: managed ? 'SHE model-proxy dsh profile patch is configured' : `dsh profile patch is ${agentConfig.status}`,
        detail: `${agentConfig.path ?? '/home/agent/.dsh/profiles/acp/cordis.patch.yml'}: ${agentConfig.detail ?? 'managed she-proxy provider'}`,
      })
    } else if (context.sandbox.networkMode === 'model-proxy') {
      checks.push({
        id: 'profile-patch',
        status: 'warn',
        label: 'dsh model-proxy profile patch is not configured',
        detail: 'Create the sandbox with dsh auto-config enabled or attach a user profile that routes through the SHE model proxy.',
      })
    }
    const health = await this.health(context)
    checks.push({
      id: 'runtime',
      status: health.ok ? 'ok' : 'fail',
      label: health.ok ? 'dsh ACP sidecar is reachable' : 'dsh ACP sidecar is unavailable',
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
    const hostToolsAvailable = capabilities.includes('tools.host-mediated')
    const concurrentPrompts = capabilities.includes('prompt.concurrent')
    const agentPresetsAvailable = capabilities.includes('session.agent-preset')
    let models: readonly AgentModelOptionView[] = []
    if (health.ok) {
      try {
        models = await this.client(context.sandbox).listModels()
        checks.push({
          id: 'models',
          status: models.length > 0 ? 'ok' : 'warn',
          label: models.length > 0 ? `${String(models.length)} dsh models are available` : 'dsh model discovery returned no models',
        })
      } catch (error) {
        checks.push({ id: 'models', status: 'warn', label: 'dsh model discovery is unavailable', detail: error instanceof Error ? error.message : String(error) })
      }
    }
    checks.push({
      id: 'team-tools',
      status: hostToolsAvailable ? 'ok' : 'warn',
      label: hostToolsAvailable
        ? 'host-mediated Team MCP tools are configured by the dsh sidecar'
        : 'dsh sidecar did not advertise host-mediated Team MCP tools',
    })
    checks.push({
      id: 'prompt-concurrency',
      status: concurrentPrompts ? 'ok' : 'warn',
      label: concurrentPrompts
        ? 'dsh sidecar supports concurrent prompts across sessions'
        : 'dsh sidecar is serialized to one active prompt (set SHE_DSH_MAX_CONCURRENT_PROMPTS > 1 to enable concurrency)',
    })
    checks.push({
      id: 'agent-preset',
      status: agentPresetsAvailable ? 'ok' : 'warn',
      label: agentPresetsAvailable
        ? 'dsh sidecar supports per-session standard/minimal Agent presets'
        : 'dsh sidecar does not advertise per-session Agent presets',
      ...(agentPresetsAvailable
        ? {}
        : { detail: 'Rebuild/restart the dsh ACP sidecar with the dual-backend image (SHE_DSH_MINIMAL_PATCH_PATH) to enable session-level standard/minimal routing.' }),
    })
    return {
      credentialAvailable,
      checks,
      models,
      modelDiscovery: models.length > 0,
      supportsModelOverride: capabilities.includes('models.prompt-override'),
      info: {
        adapter: 'dsh',
        runtime: 'she-runtime-sidecar',
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        ...(health.version === undefined ? {} : { version: health.version }),
        agentPresets: agentPresetsAvailable ? 'standard,minimal' : 'unavailable',
        ...(agentConfig === undefined ? {} : {
          profilePatchStatus: agentConfig.status,
          ...(agentConfig.path === undefined ? {} : { profilePatchPath: agentConfig.path }),
        }),
      },
    }
  }
}
