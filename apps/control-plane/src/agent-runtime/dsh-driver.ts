/** dsh command-runtime driver (headless one-shot profile). */

import { DshAgentAdapter } from '@she/agent-dsh'
import type { AgentAdapter } from '@she/agent-sdk'
import type { AgentDiagnosticCheckView, SandboxExecResult } from '@she/protocol'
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

export class DshSandboxDriver implements SandboxAgentRuntimeDriver {
  readonly kind = 'dsh'
  readonly displayName = 'dsh'
  readonly capabilities = DSH_CAPABILITIES

  credentialRef(sandboxName: string): string {
    return `sandbox-home:${sandboxName}:/home/agent/.dsh`
  }

  private adapter(context: SandboxDriverContext): DshAgentAdapter {
    const broker = context.broker
    return new DshAgentAdapter({
      exec: async (request): Promise<SandboxExecResult> => await broker.exec(context.sandbox.name, request),
    })
  }

  async health(context: SandboxDriverContext): Promise<SandboxDriverHealth> {
    const health = await this.adapter(context).health()
    return {
      ok: health.ok,
      ...(health.version === undefined ? {} : { version: health.version }),
      ...(health.detail === undefined ? {} : { detail: health.detail }),
      checkedAt: health.checkedAt,
    }
  }

  async createAdapter(context: SandboxDriverContext): Promise<AgentAdapter> {
    return this.adapter(context)
  }

  async diagnostics(context: SandboxDriverAgentContext): Promise<SandboxDriverDiagnostics> {
    const checks: AgentDiagnosticCheckView[] = []
    let credentialAvailable = false
    try {
      const profileCheck = await context.broker.exec(context.sandbox.name, {
        command: ['sh', '-lc', 'test -d /home/agent/.dsh/profiles/headless || test -d /home/agent/.dsh'],
        cwd: '/workspace',
        timeoutMs: 5_000,
      })
      credentialAvailable = profileCheck.exitCode === 0
      checks.push({
        id: 'credential',
        status: credentialAvailable ? 'ok' : 'warn',
        label: credentialAvailable ? 'dsh home/profile is present' : 'dsh home/profile has not been initialized',
        ...(credentialAvailable ? {} : { detail: 'Run a dsh profile once inside the sandbox to complete provider/auth setup; SHE does not read secrets.' }),
      })
    } catch (error) {
      checks.push({
        id: 'credential', status: 'warn', label: 'dsh profile could not be checked',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
    const health = await this.health(context)
    checks.push({
      id: 'runtime',
      status: health.ok ? 'ok' : 'fail',
      label: health.ok ? 'dsh CLI is available' : 'dsh CLI is unavailable',
      ...(health.detail === undefined ? {} : { detail: health.detail }),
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
        ...(health.version === undefined ? {} : { version: health.version }),
      },
    }
  }
}
