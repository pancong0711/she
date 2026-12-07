/** Qwen Code command-runtime driver (broker exec + headless stream-json). */

import { QwenCodeAgentAdapter } from '@she/agent-qwen-code'
import type { AgentAdapter } from '@she/agent-sdk'
import type { AgentDiagnosticCheckView, AgentRuntimeClassification, SandboxExecResult } from '@she/protocol'
import type {
  SandboxAgentRuntimeDriver,
  SandboxDriverAgentContext,
  SandboxDriverContext,
  SandboxDriverDiagnostics,
  SandboxDriverHealth,
} from './driver.js'

export const QWEN_CODE_CAPABILITIES = [
  'agent.session.create',
  'agent.session.resume',
  'agent.prompt',
  'agent.event.stream',
  'agent.status',
  'agent.health',
] as const

export class QwenCodeSandboxDriver implements SandboxAgentRuntimeDriver {
  readonly kind = 'qwen-code'
  readonly displayName = 'Qwen Code'
  readonly capabilities = QWEN_CODE_CAPABILITIES

  credentialRef(sandboxName: string): string {
    return `sandbox-home:${sandboxName}:/home/agent/.qwen`
  }

  private adapter(context: SandboxDriverContext): QwenCodeAgentAdapter {
    const broker = context.broker
    return new QwenCodeAgentAdapter({
      exec: async (request): Promise<SandboxExecResult> => await broker.exec(context.sandbox.name, request),
      ...(context.model === undefined ? {} : { model: context.model }),
    })
  }

  classify(context: SandboxDriverContext): AgentRuntimeClassification {
    if (context.sandbox.networkMode === 'model-proxy') {
      return {
        runtimeClass: 'managed',
        authMode: 'host-model-proxy',
        credentialBoundary: 'host-only',
        requiresUserLogin: false,
        detail: 'Model calls are routed through the SHE host-side model proxy capability.',
      }
    }
    return {
      runtimeClass: 'custom',
      authMode: 'sandbox-native-account',
      credentialBoundary: 'long-lived-secret-in-sandbox',
      requiresUserLogin: true,
      detail: 'Qwen Code uses its own sandbox-local account/provider authentication; SHE cannot audit every model call.',
    }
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
      const authCheck = await context.broker.exec(context.sandbox.name, {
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
    const health = await this.health(context)
    checks.push({
      id: 'runtime',
      status: health.ok ? 'ok' : 'fail',
      label: health.ok ? 'Qwen Code CLI is available' : 'Qwen Code CLI is unavailable',
      ...(health.detail === undefined ? {} : { detail: health.detail }),
    })
    return {
      credentialAvailable,
      checks,
      models: [],
      modelDiscovery: false,
      supportsModelOverride: true,
      info: {
        adapter: 'qwen-code',
        runtime: 'command',
        ...(health.version === undefined ? {} : { version: health.version }),
      },
    }
  }
}
