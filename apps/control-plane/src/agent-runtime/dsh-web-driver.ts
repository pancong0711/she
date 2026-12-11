/** dsh sandbox runtime driver: headless command mode and dsh-web-service HTTP mode. */

import { DshAgentAdapter, DshWebAgentAdapter, DshWebClient } from '@she/agent-dsh'
import type { AgentAdapter } from '@she/agent-sdk'
import type {
  AgentDiagnosticCheckView,
  AgentModelOptionView,
  SandboxExecResult,
  SandboxView,
} from '@she/protocol'
import type { SandboxBrokerClient } from '@she/client'
import { createStreamingUnixSocketFetch } from './unix-socket-fetch.js'
import type {
  SandboxAgentRuntimeDriver,
  SandboxDriverAgentContext,
  SandboxDriverContext,
  SandboxDriverDiagnostics,
  SandboxDriverHealth,
} from './driver.js'

export const DSH_CAPABILITIES = [
  'agent.session.create',
  'agent.session.dispose',
  'agent.prompt',
  'agent.event.stream',
  'agent.status',
  'agent.health',
] as const

export const DSH_WEB_CAPABILITIES = [
  'agent.session.create',
  'agent.session.resume',
  'agent.session.dispose',
  'agent.prompt',
  'agent.cancel',
  'agent.event.stream',
  'agent.status',
  'agent.health',
] as const

interface DshTransport {
  readonly baseUrl: string
  readonly fetchImpl?: typeof fetch
}

export class DshWebSandboxDriver implements SandboxAgentRuntimeDriver {
  readonly kind = 'dsh'
  readonly displayName = 'dsh'
  readonly capabilities = DSH_CAPABILITIES

  capabilitiesForRuntime(sandbox: SandboxView): readonly string[] {
    return this.isHttp(sandbox) ? DSH_WEB_CAPABILITIES : DSH_CAPABILITIES
  }

  private isHttp(sandbox: SandboxView): boolean {
    return sandbox.agentRuntime?.mode === 'http'
  }

  credentialRef(sandboxName: string): string {
    return `sandbox-home:${sandboxName}:/home/agent/.dsh`
  }

  private commandAdapter(context: SandboxDriverContext): DshAgentAdapter {
    const broker = context.broker
    return new DshAgentAdapter({
      exec: async (request): Promise<SandboxExecResult> => await broker.exec(context.sandbox.name, request),
    })
  }

  private transport(sandbox: SandboxView): DshTransport {
    const socketPath = sandbox.agentRuntime?.socketPath
    if (socketPath !== undefined && socketPath !== '') {
      return { baseUrl: 'http://she-agent-socket', fetchImpl: createStreamingUnixSocketFetch(socketPath) }
    }
    const endpoint = sandbox.agentRuntime?.endpoint
    if (endpoint === undefined || endpoint === '') throw new Error(`sandbox agent endpoint is not available: ${sandbox.name}`)
    return { baseUrl: endpoint.replace(/\/+$/, '') }
  }

  private webClient(sandbox: SandboxView): DshWebClient {
    const transport = this.transport(sandbox)
    return new DshWebClient({
      baseUrl: transport.baseUrl,
      ...(transport.fetchImpl === undefined ? {} : { fetchImpl: transport.fetchImpl }),
      timeoutMs: 10_000,
    })
  }

  private webAdapter(context: SandboxDriverContext): DshWebAgentAdapter {
    return new DshWebAgentAdapter({ client: this.webClient(context.sandbox), promptTimeoutMs: 30 * 60_000 })
  }

  async health(context: SandboxDriverContext): Promise<SandboxDriverHealth> {
    if (context.sandbox.status !== 'running') {
      return { ok: false, detail: `sandbox is ${context.sandbox.status}`, checkedAt: Date.now() }
    }
    try {
      const health = this.isHttp(context.sandbox)
        ? await this.webAdapter(context).health()
        : await this.commandAdapter(context).health()
      return {
        ok: health.ok,
        ...(health.version === undefined ? {} : { version: health.version }),
        ...(health.detail === undefined ? {} : { detail: health.detail }),
        checkedAt: health.checkedAt,
      }
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error), checkedAt: Date.now() }
    }
  }

  async createAdapter(context: SandboxDriverContext): Promise<AgentAdapter> {
    return this.isHttp(context.sandbox) ? this.webAdapter(context) : this.commandAdapter(context)
  }

  private async profileCheck(context: SandboxDriverAgentContext, profile: 'headless' | 'web'): Promise<AgentDiagnosticCheckView> {
    try {
      const result = await context.broker.exec(context.sandbox.name, {
        command: ['sh', '-lc', `test -d /home/agent/.dsh/profiles/${profile} || test -d /home/agent/.dsh`],
        cwd: '/workspace',
        timeoutMs: 5_000,
      })
      const available = result.exitCode === 0
      return {
        id: 'credential',
        status: available ? 'ok' : 'warn',
        label: available ? `dsh ${profile} profile is present` : `dsh ${profile} profile has not been initialized`,
        ...(available ? {} : { detail: 'Run the profile once inside the sandbox to complete provider/auth setup; SHE does not read secrets.' }),
      }
    } catch (error) {
      return {
        id: 'credential',
        status: 'warn',
        label: `dsh ${profile} profile could not be checked`,
        detail: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async diagnostics(context: SandboxDriverAgentContext): Promise<SandboxDriverDiagnostics> {
    const httpMode = this.isHttp(context.sandbox)
    const checks: AgentDiagnosticCheckView[] = [await this.profileCheck(context, httpMode ? 'web' : 'headless')]
    let credentialAvailable = checks[0]?.status === 'ok'
    const agentConfig = context.sandbox.modelProxy?.agentConfig
    if (agentConfig !== undefined) {
      const managed = agentConfig.status === 'configured' || agentConfig.status === 'merged'
      checks.push({
        id: 'profile-patch',
        status: managed ? 'ok' : 'warn',
        label: managed ? 'SHE model-proxy dsh profile patch is configured' : `dsh profile patch is ${agentConfig.status}`,
        detail: `${agentConfig.path ?? '/home/agent/.dsh/profiles/headless/cordis.patch.yml'}: ${agentConfig.detail ?? 'managed she-proxy provider'}`,
      })
    } else if (context.sandbox.networkMode === 'model-proxy') {
      checks.push({
        id: 'profile-patch',
        status: 'warn',
        label: 'dsh model-proxy profile patch is not configured',
        detail: 'Create the sandbox with dsh auto-config enabled or attach a user profile that routes through the SHE model proxy.',
      })
    }

    let models: readonly AgentModelOptionView[] = []
    let modelDiscovery = false
    let supportsModelOverride = false
    if (httpMode) {
      try {
        const client = this.webClient(context.sandbox)
        models = await client.listModels()
        modelDiscovery = true
        supportsModelOverride = true
        checks.push({
          id: 'models',
          status: models.length > 0 ? 'ok' : 'warn',
          label: models.length > 0 ? `${String(models.length)} models are available` : 'no models are available',
          ...(models.length === 0 ? { detail: 'Configure the dsh web profile provider and restart dsh web.' } : {}),
        })
      } catch (error) {
        checks.push({
          id: 'models',
          status: 'warn',
          label: 'dsh-web-service model catalog is unavailable',
          detail: error instanceof Error ? error.message : String(error),
        })
      }
    }

    const health = await this.health(context)
    checks.push({
      id: 'runtime',
      status: health.ok ? 'ok' : 'fail',
      label: health.ok ? (httpMode ? 'dsh-web-service is reachable' : 'dsh CLI is available') : (httpMode ? 'dsh-web-service is unavailable' : 'dsh CLI is unavailable'),
      ...(health.detail === undefined ? {} : { detail: health.detail }),
    })
    checks.push({
      id: 'team-tools',
      status: 'warn',
      label: 'host-mediated Team MCP tools are not available for this dsh runtime',
      detail: httpMode
        ? 'SHE injects read-only TeamGroup context into prompts. Team messaging/delegation requires the planned dsh-web Team tool bridge.'
        : 'Use a runtime with Team MCP support for team messaging/delegation. Read-only TeamGroup context is still injected into prompts.',
    })
    return {
      credentialAvailable,
      checks,
      models,
      modelDiscovery,
      supportsModelOverride,
      info: {
        adapter: 'dsh',
        runtime: httpMode ? 'http' : 'command',
        sessionResume: httpMode,
        teamTools: 'prompt-context-only',
        modelProxyMode: 'managed-profile-patch',
        ...(agentConfig === undefined ? {} : {
          profilePatchStatus: agentConfig.status,
          ...(agentConfig.path === undefined ? {} : { profilePatchPath: agentConfig.path }),
        }),
        ...(health.version === undefined ? {} : { version: health.version }),
      },
    }
  }
}
