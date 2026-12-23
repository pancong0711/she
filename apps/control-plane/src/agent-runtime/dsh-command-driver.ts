/** dsh sandbox runtime driver: legacy headless command mode. */

import { DshAgentAdapter } from '@she/agent-dsh'
import type { AgentAdapter } from '@she/agent-sdk'
import type {
  AgentDiagnosticCheckView,
  SandboxExecResult,
  SandboxView,
} from '@she/protocol'
import type { SandboxBrokerClient } from '@she/client'
import type {
  SandboxAgentRuntimeDriver,
  SandboxDriverAgentContext,
  SandboxDriverContext,
  SandboxDriverDiagnostics,
  SandboxDriverHealth,
} from './driver.js'

export const DSH_COMMAND_CAPABILITIES = [
  'agent.session.create',
  'agent.session.dispose',
  'agent.prompt',
  'agent.event.stream',
  'agent.status',
  'agent.health',
] as const

/**
 * Legacy one-shot dsh headless runtime.
 *
 * Long-lived dsh conversations use the ACP sidecar (`DshSandboxDriver`). This
 * driver only keeps the existing `dsh --profile headless "<job>"` command
 * runtime working for backwards compatibility.
 */
export class DshCommandSandboxDriver implements SandboxAgentRuntimeDriver {
  readonly kind = 'dsh'
  readonly displayName = 'dsh (command)'
  readonly capabilities = DSH_COMMAND_CAPABILITIES

  credentialRef(sandboxName: string): string {
    return `sandbox-home:${sandboxName}:/home/agent/.dsh`
  }

  private commandAdapter(context: SandboxDriverContext): DshAgentAdapter {
    const broker = context.broker
    // DSH's internal Landlock/bwrap policy only permits the session workspace,
    // /outbox and explicit extra roots. Pass each read-write shared mount
    // explicitly so DSH tools can write the Agent's own shared folder while
    // ro mounts remain enforced by Docker.
    const writableSharedMounts = (context.sandbox.sharedMounts ?? [])
      .filter(mount => !mount.readOnly)
      .map(mount => mount.mountPath)
    return new DshAgentAdapter({
      exec: async (request): Promise<SandboxExecResult> => await broker.exec(context.sandbox.name, request),
      additionalWritableRoots: ['/outbox', ...writableSharedMounts],
    })
  }

  async health(context: SandboxDriverContext): Promise<SandboxDriverHealth> {
    if (context.sandbox.status !== 'running') {
      return { ok: false, detail: `sandbox is ${context.sandbox.status}`, checkedAt: Date.now() }
    }
    try {
      const health = await this.commandAdapter(context).health()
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
    return this.commandAdapter(context)
  }

  private async profileCheck(context: SandboxDriverAgentContext): Promise<AgentDiagnosticCheckView> {
    try {
      const result = await context.broker.exec(context.sandbox.name, {
        command: ['sh', '-lc', 'test -d /home/agent/.dsh/profiles/headless || test -d /home/agent/.dsh'],
        cwd: '/workspace',
        timeoutMs: 5_000,
      })
      const available = result.exitCode === 0
      return {
        id: 'credential',
        status: available ? 'ok' : 'warn',
        label: available ? 'dsh headless profile is present' : 'dsh headless profile has not been initialized',
        ...(available ? {} : { detail: 'Run the profile once inside the sandbox to complete provider/auth setup; SHE does not read secrets.' }),
      }
    } catch (error) {
      return {
        id: 'credential',
        status: 'warn',
        label: 'dsh headless profile could not be checked',
        detail: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async diagnostics(context: SandboxDriverAgentContext): Promise<SandboxDriverDiagnostics> {
    const checks: AgentDiagnosticCheckView[] = [await this.profileCheck(context)]
    const credentialAvailable = checks[0]?.status === 'ok'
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

    const health = await this.health(context)
    checks.push({
      id: 'runtime',
      status: health.ok ? 'ok' : 'fail',
      label: health.ok ? 'dsh CLI is available' : 'dsh CLI is unavailable',
      ...(health.detail === undefined ? {} : { detail: health.detail }),
    })
    checks.push({
      id: 'team-tools',
      status: 'warn',
      label: 'host-mediated Team MCP tools are not available for this dsh runtime',
      detail: 'Use a runtime with Team MCP support for team messaging/delegation. Read-only TeamGroup context is still injected into prompts.',
    })
    return {
      credentialAvailable,
      checks,
      models: [],
      modelDiscovery: false,
      supportsModelOverride: false,
      info: {
        adapter: 'dsh',
        runtime: 'command',
        sessionResume: false,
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
