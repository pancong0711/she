/** Qoder CN sandbox runtime (in-sandbox SDK bridge + custom sandbox-native auth). */

import { RuntimeHttpAdapter, RuntimeHttpClient } from '@she/agent-runtime'
import { SHE_AGENT_RUNTIME_PROTOCOL_VERSION } from '@she/agent-runtime/protocol'
import type { AgentAdapter } from '@she/agent-sdk'
import type {
  AgentDiagnosticCheckView,
  AgentModelOptionView,
  AgentRuntimeClassification,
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

export { createStreamingUnixSocketFetch } from './unix-socket-fetch.js'

const QODER_AUTH_DIR = '/home/agent/.qoder-cn/.auth'

export const QODER_CAPABILITIES = [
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

export class QoderSandboxDriver implements SandboxAgentRuntimeDriver {
  readonly kind = 'qoder'
  readonly displayName = 'Qoder CN'
  readonly capabilities = QODER_CAPABILITIES

  credentialRef(sandboxName: string): string {
    return `sandbox-home:${sandboxName}:${QODER_AUTH_DIR}`
  }

  classify(_context: SandboxDriverContext): AgentRuntimeClassification {
    return {
      runtimeClass: 'custom',
      authMode: 'sandbox-native-account',
      credentialBoundary: 'long-lived-secret-in-sandbox',
      requiresUserLogin: true,
      detail: 'Qoder CN authenticates with a Qoder account/PAT/SA inside the sandbox. Use a dedicated Service Account, short TTL, egress allowlist and one sandbox per worker. This is not equivalent to a host-side model proxy.',
    }
  }

  private transport(sandbox: SandboxView): { readonly baseUrl: string; readonly fetchImpl?: typeof fetch } {
    const socketPath = sandbox.agentRuntime?.socketPath
    if (socketPath !== undefined && socketPath !== '') {
      return { baseUrl: 'http://she-qoder-bridge', fetchImpl: createStreamingUnixSocketFetch(socketPath) }
    }
    const endpoint = sandbox.agentRuntime?.endpoint
    if (endpoint === undefined || endpoint === '') throw new Error(`Qoder bridge endpoint is not available: ${sandbox.name}`)
    return { baseUrl: endpoint.replace(/\/+$/, '') }
  }

  async health(context: SandboxDriverContext): Promise<SandboxDriverHealth> {
    const { sandbox } = context
    if (sandbox.status !== 'running') return { ok: false, detail: `sandbox is ${sandbox.status}`, checkedAt: Date.now() }
    try {
      const transport = this.transport(sandbox)
      const client = new RuntimeHttpClient({
        baseUrl: transport.baseUrl,
        ...(transport.fetchImpl === undefined ? {} : { fetchImpl: transport.fetchImpl }),
        timeoutMs: 3_000,
      })
      const health = await client.health()
      if (!health.ok) return { ok: false, detail: 'Qoder runtime sidecar health check failed', checkedAt: Date.now() }
      if (health.protocolVersion !== SHE_AGENT_RUNTIME_PROTOCOL_VERSION) {
        return {
          ok: false,
          detail: `Qoder runtime sidecar protocol ${health.protocolVersion} is not compatible with ${SHE_AGENT_RUNTIME_PROTOCOL_VERSION}`,
          checkedAt: Date.now(),
        }
      }
      let runtimeCapabilities: readonly string[]
      try {
        runtimeCapabilities = (await client.capabilities()).capabilities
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
      const result = await context.broker.exec(context.sandbox.name, {
        command: ['sh', '-lc', `test -d ${QODER_AUTH_DIR}`],
        cwd: '/workspace',
        timeoutMs: 5_000,
      })
      credentialAvailable = result.exitCode === 0
      checks.push({
        id: 'credential',
        status: credentialAvailable ? 'ok' : 'warn',
        label: credentialAvailable ? 'Qoder sandbox auth directory is present' : 'Qoder sandbox login has not been configured',
        detail: 'This is a sandbox-native account boundary. Prefer a dedicated Service Account and short-lived SAT; never share a personal PAT across workers.',
      })
    } catch (error) {
      checks.push({ id: 'credential', status: 'warn', label: 'Qoder auth directory could not be checked', detail: error instanceof Error ? error.message : String(error) })
    }
    const health = await this.health(context)
    checks.push({
      id: 'bridge',
      status: health.ok ? 'ok' : 'fail',
      label: health.ok ? 'Qoder SDK bridge is reachable' : 'Qoder SDK bridge is unavailable',
      ...(health.detail === undefined ? {} : { detail: health.detail }),
    })
    let models: readonly AgentModelOptionView[] = []
    if (health.ok) {
      try {
        const transport = this.transport(context.sandbox)
        const client = new RuntimeHttpClient({
          baseUrl: transport.baseUrl,
          ...(transport.fetchImpl === undefined ? {} : { fetchImpl: transport.fetchImpl }),
        })
        models = await client.listModels()
        checks.push({
          id: 'models',
          status: models.length > 0 ? 'ok' : 'warn',
          label: models.length > 0 ? `${String(models.length)} Qoder models are configured` : 'Qoder model discovery is not configured',
          ...(models.length === 0 ? { detail: 'Set QODER_BRIDGE_MODELS on the bridge or provide an SDK model catalog adapter.' } : {}),
        })
      } catch (error) {
        checks.push({ id: 'models', status: 'warn', label: 'Qoder model catalog is unavailable', detail: error instanceof Error ? error.message : String(error) })
      }
    }
    checks.push({
      id: 'trust',
      status: 'warn',
      label: 'custom runtime · sandbox-native Qoder authentication',
      detail: 'Long-lived login material may be readable by agent tools. Use Qoder as a dedicated worker in an isolated sandbox and treat its output as untrusted.',
    })
    return {
      credentialAvailable,
      checks,
      models,
      modelDiscovery: models.length > 0,
      supportsModelOverride: true,
      info: {
        adapter: 'qoder',
        runtime: 'she-runtime-sidecar',
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        authBoundary: 'sandbox-native-account',
        ...(health.version === undefined ? {} : { version: health.version }),
      },
    }
  }
}
