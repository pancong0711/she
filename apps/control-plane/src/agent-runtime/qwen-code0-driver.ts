/** Qwen Code 0.x daemon sidecar driver (she-agent-runtime.v1). */

import { RuntimeHttpAdapter, RuntimeHttpClient } from '@she/agent-runtime'
import { SHE_AGENT_RUNTIME_PROTOCOL_VERSION } from '@she/agent-runtime/protocol'
import type { AgentAdapter } from '@she/agent-sdk'
import type { AgentRuntimeClassification, AgentDiagnosticCheckView, AgentModelOptionView, SandboxView } from '@she/protocol'
import type {
  SandboxAgentRuntimeDriver,
  SandboxDriverAgentContext,
  SandboxDriverContext,
  SandboxDriverDiagnostics,
  SandboxDriverHealth,
} from './driver.js'
import { createStreamingUnixSocketFetch } from './unix-socket-fetch.js'

const QWEN_AUTH_PATHS = ['/home/agent/.qwen', '/home/agent/.config/qwen']

export const QWEN_CODE0_SIDECAR_CAPABILITIES = [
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

export class QwenCode0SidecarSandboxDriver implements SandboxAgentRuntimeDriver {
  readonly kind = 'qwen-code-0'
  readonly displayName = 'Qwen Code 0'
  readonly capabilities = QWEN_CODE0_SIDECAR_CAPABILITIES

  credentialRef(sandboxName: string): string {
    return `sandbox-home:${sandboxName}:/home/agent/.qwen`
  }

  private transport(sandbox: SandboxView): { readonly baseUrl: string; readonly fetchImpl?: typeof fetch } {
    const socketPath = sandbox.agentRuntime?.socketPath
    if (socketPath !== undefined && socketPath !== '') {
      return { baseUrl: 'http://she-qwen-code0-sidecar', fetchImpl: createStreamingUnixSocketFetch(socketPath) }
    }
    const endpoint = sandbox.agentRuntime?.endpoint
    if (endpoint === undefined || endpoint === '') throw new Error(`Qwen Code 0 sidecar endpoint is not available: ${sandbox.name}`)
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
    if (context.sandbox.networkMode === 'model-proxy' || context.sandbox.networkMode === 'egress-proxy') {
      return {
        runtimeClass: 'managed',
        authMode: 'host-model-proxy',
        credentialBoundary: 'host-only',
        requiresUserLogin: false,
        detail: 'Qwen Code 0 model calls are routed through the SHE host-side model proxy capability.',
      }
    }
    return {
      runtimeClass: 'custom',
      authMode: 'sandbox-native-account',
      credentialBoundary: 'long-lived-secret-in-sandbox',
      requiresUserLogin: true,
      detail: 'Qwen Code 0 uses sandbox-native account/provider authentication; SHE cannot audit every model call.',
    }
  }

  async health(context: SandboxDriverContext): Promise<SandboxDriverHealth> {
    if (context.sandbox.status !== 'running') return { ok: false, detail: `sandbox is ${context.sandbox.status}`, checkedAt: Date.now() }
    try {
      const health = await this.client(context.sandbox).health()
      if (!health.ok) return { ok: false, detail: 'Qwen Code 0 sidecar health check failed', checkedAt: Date.now() }
      if (health.protocolVersion !== SHE_AGENT_RUNTIME_PROTOCOL_VERSION) {
        return {
          ok: false,
          detail: `Qwen Code 0 sidecar protocol ${health.protocolVersion} is incompatible with ${SHE_AGENT_RUNTIME_PROTOCOL_VERSION}`,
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
      const authCheck = await context.broker.exec(context.sandbox.name, {
        command: ['sh', '-lc', QWEN_AUTH_PATHS.map(path => `test -d ${path}`).join(' || ')],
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
        id: 'credential',
        status: 'warn',
        label: 'Qwen Code auth could not be checked',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
    const health = await this.health(context)
    checks.push({
      id: 'runtime',
      status: health.ok ? 'ok' : 'fail',
      label: health.ok ? 'Qwen Code 0 sidecar is reachable' : 'Qwen Code 0 sidecar is unavailable',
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
          label: models.length > 0 ? `${String(models.length)} Qwen models are available` : 'Qwen model discovery returned no models',
        })
      } catch (error) {
        checks.push({ id: 'models', status: 'warn', label: 'Qwen model discovery is unavailable', detail: error instanceof Error ? error.message : String(error) })
      }
    }
    const teamToolsAvailable = capabilities.includes('tools.host-mediated')
    const concurrentPrompts = capabilities.includes('prompt.concurrent')
    checks.push({
      id: 'team-tools',
      status: teamToolsAvailable ? 'ok' : 'warn',
      label: teamToolsAvailable
        ? 'host-mediated Team MCP tools are configured by the Qwen sidecar'
        : 'Qwen sidecar did not advertise host-mediated Team MCP tools',
    })
    checks.push({
      id: 'prompt-concurrency',
      status: concurrentPrompts ? 'ok' : 'warn',
      label: concurrentPrompts
        ? 'Qwen ACP sidecar supports concurrent prompts across sessions'
        : 'Qwen sidecar is serialized to one active prompt (use ACP backend and set SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS > 1)',
    })
    return {
      credentialAvailable,
      checks,
      models,
      modelDiscovery: models.length > 0,
      supportsModelOverride: capabilities.includes('models.prompt-override'),
      info: {
        adapter: 'qwen-code-0',
        runtime: 'she-runtime-sidecar',
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        ...(health.version === undefined ? {} : { version: health.version }),
      },
    }
  }
}
