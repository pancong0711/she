/** Qoder CN sandbox runtime (in-sandbox SDK bridge + custom sandbox-native auth). */

import { request as httpRequest } from 'node:http'
import { QoderAgentAdapter } from '@she/agent-qoder'
import type { AgentAdapter } from '@she/agent-sdk'
import type {
  AgentDiagnosticCheckView,
  AgentModelOptionView,
  SandboxView,
  TeamToolName,
} from '@she/protocol'
import type {
  SandboxAgentRuntimeDriver,
  SandboxDriverAgentContext,
  SandboxDriverContext,
  SandboxDriverDiagnostics,
  SandboxDriverHealth,
} from './driver.js'

const QODER_AUTH_DIR = '/home/agent/.qoder-cn/.auth'

function bodyBuffer(body: RequestInit['body']): Buffer | undefined {
  if (body === null || body === undefined) return undefined
  if (typeof body === 'string') return Buffer.from(body, 'utf8')
  if (body instanceof Uint8Array) return Buffer.from(body)
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  throw new Error('Qoder Unix-socket transport only supports buffered request bodies')
}

/** Streaming fetch over a host Unix socket; used by the broker agent tunnel. */
export function createStreamingUnixSocketFetch(socketPath: string): typeof fetch {
  return async (input, init = {}) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(rawUrl)
    const headers = new Headers(init.headers)
    const body = bodyBuffer(init.body)
    if (body !== undefined && !headers.has('content-length')) headers.set('content-length', String(body.byteLength))
    return await new Promise<Response>((resolvePromise, rejectPromise) => {
      const request = httpRequest({
        socketPath,
        path: `${url.pathname}${url.search}`,
        method: init.method ?? 'GET',
        headers: Object.fromEntries(headers.entries()),
      }, response => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            response.on('data', chunk => controller.enqueue(new Uint8Array(Buffer.from(chunk))))
            response.on('end', () => controller.close())
            response.on('error', error => controller.error(error))
          },
          cancel() {
            response.destroy()
          },
        })
        const responseHeaders = new Headers()
        for (const [key, value] of Object.entries(response.headers)) {
          if (value === undefined) continue
          if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, item)
          else responseHeaders.set(key, value)
        }
        resolvePromise(new Response(stream, { status: response.statusCode ?? 502, headers: responseHeaders }))
      })
      request.on('error', rejectPromise)
      const signal = init.signal
      const onAbort = (): void => { request.destroy(new Error('Qoder bridge request aborted')) }
      if (signal?.aborted === true) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      request.once('close', () => signal?.removeEventListener('abort', onAbort))
      if (body === undefined) request.end()
      else request.end(body)
    })
  }
}

export const QODER_CAPABILITIES = [
  'agent.session.create',
  'agent.session.resume',
  'agent.session.dispose',
  'agent.prompt',
  'agent.cancel',
  'agent.event.stream',
  'agent.status',
  'agent.health',
] as const

export class QoderLegacySandboxDriver implements SandboxAgentRuntimeDriver {
  readonly kind = 'qoder'
  readonly displayName = 'Qoder CN'
  readonly capabilities = QODER_CAPABILITIES

  credentialRef(sandboxName: string): string {
    return `sandbox-home:${sandboxName}:${QODER_AUTH_DIR}`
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

  private async request(sandbox: SandboxView, path: string, timeoutMs: number): Promise<Response> {
    const transport = this.transport(sandbox)
    const fetchImpl = transport.fetchImpl ?? fetch
    return await fetchImpl(`${transport.baseUrl}${path}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    })
  }

  async health(context: SandboxDriverContext): Promise<SandboxDriverHealth> {
    const { sandbox } = context
    if (sandbox.status !== 'running') return { ok: false, detail: `sandbox is ${sandbox.status}`, checkedAt: Date.now() }
    try {
      const response = await this.request(sandbox, sandbox.agentRuntime?.healthPath ?? '/health', 3_000)
      if (!response.ok) return { ok: false, detail: `Qoder bridge HTTP ${String(response.status)}`, checkedAt: Date.now() }
      const body = await response.json() as { ok?: unknown; bridgeVersion?: unknown; detail?: unknown }
      if (body.ok !== true) return { ok: false, detail: 'Qoder bridge health check failed', checkedAt: Date.now() }
      return {
        ok: true,
        ...(typeof body.bridgeVersion === 'string' ? { version: body.bridgeVersion } : {}),
        ...(typeof body.detail === 'string' ? { detail: body.detail } : {}),
        checkedAt: Date.now(),
      }
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error), checkedAt: Date.now() }
    }
  }

  async createAdapter(context: SandboxDriverContext): Promise<AgentAdapter> {
    const transport = this.transport(context.sandbox)
    return new QoderAgentAdapter({
      baseUrl: transport.baseUrl,
      ...(transport.fetchImpl === undefined ? {} : { fetchImpl: transport.fetchImpl }),
      ...(context.model === undefined ? {} : { defaultModel: context.model }),
      ...(context.agentId === undefined ? {} : { agentId: context.agentId }),
      ...(context.teamTools === undefined
        ? {}
        : {
            teamTools: {
              enabled: true,
              handleToolRequest: async (request, toolContext) => await context.teamTools!.handle({
                actor: {
                  requestId: toolContext.requestId,
                  agentId: toolContext.agentId,
                  sessionId: toolContext.sessionId,
                  promptId: toolContext.promptId,
                  ...(toolContext.taskId === undefined ? {} : { taskId: toolContext.taskId }),
                  ...(toolContext.topicId === undefined ? {} : { topicId: toolContext.topicId }),
                },
                toolName: request.toolName as TeamToolName,
                input: request.input,
              }),
            },
          }),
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
        const adapter = new QoderAgentAdapter({
          baseUrl: transport.baseUrl,
          ...(transport.fetchImpl === undefined ? {} : { fetchImpl: transport.fetchImpl }),
        })
        models = await adapter.listModels()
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
        runtime: 'sdk-http-bridge',
        authBoundary: 'sandbox-native-account',
        ...(health.version === undefined ? {} : { version: health.version }),
      },
    }
  }
}
