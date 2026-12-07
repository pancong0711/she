/** OpenCode sandbox runtime driver (HTTP service + service credential). */

import { request as httpRequest } from 'node:http'
import { RuntimeHttpAdapter, RuntimeHttpClient } from '@she/agent-runtime'
import { SHE_AGENT_RUNTIME_PROTOCOL_VERSION } from '@she/agent-runtime/protocol'
import { OpenCodeAgentAdapter, OpenCodeClient, createUnixSocketWebSocketConstructor } from '@she/agent-opencode'
import type { AgentAdapter } from '@she/agent-sdk'
import type {
  AgentRuntimeClassification,
  AgentDiagnosticCheckView,
  AgentHealth,
  AgentModelOptionView,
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

const SANDBOX_CREDENTIAL_PATH = '/home/agent/.local/state/opencode/service.json'

function requestBodyBuffer(body: RequestInit['body']): Buffer | undefined {
  if (body === null || body === undefined) return undefined
  if (typeof body === 'string') return Buffer.from(body, 'utf8')
  if (body instanceof Uint8Array) return Buffer.from(body)
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  throw new Error('Unix-socket Agent transport only supports buffered request bodies')
}

/** Fetch-compatible HTTP transport over a host Unix domain socket. */
export function createUnixSocketFetch(socketPath: string): typeof fetch {
  return async (input, init = {}) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(rawUrl)
    const headers = new Headers(init.headers)
    const body = requestBodyBuffer(init.body)
    if (body !== undefined && !headers.has('content-length')) headers.set('content-length', String(body.byteLength))
    return await new Promise<Response>((resolvePromise, rejectPromise) => {
      const request = httpRequest({
        socketPath,
        path: `${url.pathname}${url.search}`,
        method: init.method ?? 'GET',
        headers: Object.fromEntries(headers.entries()),
      }, response => {
        const chunks: Buffer[] = []
        response.on('data', chunk => chunks.push(Buffer.from(chunk)))
        response.on('error', rejectPromise)
        response.on('end', () => {
          const responseHeaders = new Headers()
          for (const [key, value] of Object.entries(response.headers)) {
            if (value === undefined) continue
            if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, item)
            else responseHeaders.set(key, value)
          }
          resolvePromise(new Response(Buffer.concat(chunks), {
            status: response.statusCode ?? 502,
            headers: responseHeaders,
          }))
        })
      })
      request.on('error', rejectPromise)
      const signal = init.signal
      const onAbort = (): void => { request.destroy(new Error('agent request aborted')) }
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

interface SandboxCredential {
  readonly password: string
  readonly version?: string
}

export const OPENCODE_SANDBOX_CAPABILITIES = [
  'agent.session.create',
  'agent.session.resume',
  'agent.prompt',
  'agent.event.stream',
  'agent.status',
  'agent.health',
  'agent.interaction.reply',
] as const

export class OpenCodeSandboxDriver implements SandboxAgentRuntimeDriver {
  readonly kind = 'opencode'
  readonly displayName = 'OpenCode'
  readonly capabilities = OPENCODE_SANDBOX_CAPABILITIES
  private readonly credentialCache = new Map<string, { readonly checkedAt: number; readonly credential: SandboxCredential }>()

  credentialRef(sandboxName: string): string {
    return `sandbox-exec:${sandboxName}:${SANDBOX_CREDENTIAL_PATH}`
  }

  private runtimeUsesSidecar(sandbox: SandboxView): boolean {
    return sandbox.agentRuntime?.healthPath === '/v1/health' || sandbox.agentRuntime?.containerPort === 4101
  }

  private transport(sandbox: SandboxView): { readonly baseUrl: string; readonly fetchImpl?: typeof fetch; readonly socketPath?: string } {
    const socketPath = sandbox.agentRuntime?.socketPath
    if (socketPath !== undefined && socketPath !== '') {
      return { baseUrl: 'http://she-agent-socket', fetchImpl: createUnixSocketFetch(socketPath), socketPath }
    }
    const endpoint = sandbox.agentRuntime?.endpoint
    if (endpoint === undefined) throw new Error(`sandbox agent endpoint is not available: ${sandbox.name}`)
    return { baseUrl: endpoint.replace(/\/+$/, '') }
  }

  private sidecarClient(sandbox: SandboxView): RuntimeHttpClient {
    const transport = this.transport(sandbox)
    return new RuntimeHttpClient({
      baseUrl: transport.baseUrl,
      ...(transport.fetchImpl === undefined ? {} : { fetchImpl: transport.fetchImpl }),
      timeoutMs: 5_000,
    })
  }

  private async response(sandbox: SandboxView, path: string, headers: RequestInit['headers'], timeoutMs: number): Promise<Response> {
    const transport = this.transport(sandbox)
    const fetchImpl = transport.fetchImpl ?? fetch
    return await fetchImpl(`${transport.baseUrl}${path}`, {
      ...(headers === undefined ? {} : { headers }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    })
  }

  async readCredential(broker: SandboxBrokerClient, sandboxName: string): Promise<SandboxCredential> {
    const cache = this.credentialCache.get(sandboxName)
    if (cache !== undefined && Date.now() - cache.checkedAt < 10_000) return cache.credential
    const result = await broker.exec(sandboxName, {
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
    const credential = {
      password: parsed.password,
      ...(typeof parsed.version === 'string' ? { version: parsed.version } : {}),
    }
    this.credentialCache.set(sandboxName, { checkedAt: Date.now(), credential })
    return credential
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
      detail: 'OpenCode credentials and provider config live in the sandbox home unless the sandbox uses model-proxy.',
    }
  }

  async health(context: SandboxDriverContext): Promise<SandboxDriverHealth> {
    const { sandbox, broker } = context
    if (sandbox.status !== 'running') {
      return { ok: false, detail: `sandbox is ${sandbox.status}`, checkedAt: Date.now() }
    }
    try {
      if (this.runtimeUsesSidecar(sandbox)) {
        const health = await this.sidecarClient(sandbox).health()
        if (!health.ok) return { ok: false, detail: health.detail ?? 'OpenCode sidecar health check failed', checkedAt: Date.now() }
        if (health.protocolVersion !== SHE_AGENT_RUNTIME_PROTOCOL_VERSION) {
          return {
            ok: false,
            detail: `OpenCode sidecar protocol ${health.protocolVersion} is incompatible with ${SHE_AGENT_RUNTIME_PROTOCOL_VERSION}`,
            checkedAt: Date.now(),
          }
        }
        return {
          ok: true,
          ...(health.version === undefined ? {} : { version: health.version }),
          ...(health.detail === undefined ? {} : { detail: health.detail }),
          checkedAt: Date.now(),
        }
      }
      const credential = await this.readCredential(broker, sandbox.name)
      const response = await this.response(sandbox, sandbox.agentRuntime?.healthPath ?? '/api/info', {
        accept: 'application/json',
        authorization: `Basic ${Buffer.from(`opencode:${credential.password}`, 'utf8').toString('base64')}`,
      }, 3_000)
      if (!response.ok) {
        return {
          ok: false,
          detail: response.status === 401 ? 'OpenCode authentication failed' : `OpenCode HTTP ${String(response.status)}`,
          checkedAt: Date.now(),
        }
      }
      const info = await response.json().catch(() => undefined) as { version?: unknown } | undefined
      const version = typeof info?.version === 'string' ? info.version : credential.version
      return { ok: true, ...(version === undefined ? {} : { version }), checkedAt: Date.now() }
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error), checkedAt: Date.now() }
    }
  }

  async createAdapter(context: SandboxDriverContext): Promise<AgentAdapter> {
    const transport = this.transport(context.sandbox)
    if (this.runtimeUsesSidecar(context.sandbox)) {
      return new RuntimeHttpAdapter({
        baseUrl: transport.baseUrl,
        ...(transport.fetchImpl === undefined ? {} : { fetchImpl: transport.fetchImpl }),
        ...(context.agentId === undefined ? {} : { agentId: context.agentId }),
        ...(context.hostTools === undefined ? {} : { hostTools: context.hostTools }),
      })
    }
    const credential = await this.readCredential(context.broker, context.sandbox.name)
    return new OpenCodeAgentAdapter({
      baseUrl: transport.baseUrl,
      username: 'opencode',
      credential: credential.password,
      client: new OpenCodeClient({
        baseUrl: transport.baseUrl,
        username: 'opencode',
        credential: credential.password,
        ...(transport.fetchImpl === undefined ? {} : { fetchImpl: transport.fetchImpl }),
      }),
      ...(context.agentId === undefined ? {} : { agentId: context.agentId }),
      ...(context.hostTools === undefined ? {} : { hostTools: context.hostTools }),
      ...(transport.socketPath === undefined ? {} : { WebSocketImpl: createUnixSocketWebSocketConstructor(transport.socketPath) }),
    })
  }

  async diagnostics(context: SandboxDriverAgentContext): Promise<SandboxDriverDiagnostics> {
    const { sandbox } = context
    if (this.runtimeUsesSidecar(sandbox)) return await this.sidecarDiagnostics(context)
    const { broker, agent } = context
    const checks: AgentDiagnosticCheckView[] = []
    let credentialAvailable = false
    let password: string | undefined
    const endpoint = agent.endpoint ?? sandbox.agentRuntime?.endpoint
    try {
      const credential = await this.readCredential(broker, sandbox.name)
      password = credential.password
      credentialAvailable = true
    } catch (error) {
      checks.push({
        id: 'credential',
        status: 'fail',
        label: 'credential cannot be read',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
    if (credentialAvailable) checks.push({ id: 'credential', status: 'ok', label: 'credential reference is readable' })

    let info: Record<string, unknown> | undefined
    const models: AgentModelOptionView[] = []
    if (endpoint !== undefined && password !== undefined) {
      try {
        const auth = `Basic ${Buffer.from(`opencode:${password}`, 'utf8').toString('base64')}`
        const response = await this.response(sandbox, sandbox.agentRuntime?.healthPath ?? '/api/info', {
          accept: 'application/json',
          authorization: auth,
        }, 5_000)
        if (!response.ok) throw new Error(`OpenCode HTTP ${String(response.status)}`)
        const body = await response.json() as unknown
        info = typeof body === 'object' && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : {}
        checks.push({ id: 'endpoint', status: 'ok', label: 'OpenCode endpoint is reachable' })
      } catch (error) {
        checks.push({
          id: 'endpoint', status: 'fail', label: 'OpenCode endpoint is not reachable',
          detail: error instanceof Error ? error.message : String(error),
        })
      }
      if (checks.find(check => check.id === 'endpoint')?.status === 'ok') {
        try {
          const auth = `Basic ${Buffer.from(`opencode:${password}`, 'utf8').toString('base64')}`
          const response = await this.response(sandbox, '/api/model', {
            accept: 'application/json',
            authorization: auth,
          }, 5_000)
          if (!response.ok) throw new Error(`OpenCode model endpoint HTTP ${String(response.status)}`)
          const body = await response.json() as { data?: readonly Record<string, unknown>[] }
          for (const item of body.data ?? []) {
            if (typeof item.providerID !== 'string' || typeof item.modelID !== 'string') continue
            models.push({
              providerId: item.providerID,
              modelId: item.modelID,
              ...(typeof item.name === 'string' ? { name: item.name } : {}),
              variants: Array.isArray(item.variants)
                ? item.variants.flatMap(variant => {
                    if (typeof variant === 'string') return [variant]
                    if (typeof variant === 'object' && variant !== null && typeof (variant as { id?: unknown }).id === 'string') {
                      return [(variant as { id: string }).id]
                    }
                    return []
                  })
                : [],
            })
          }
          checks.push({
            id: 'models',
            status: models.length > 0 ? 'ok' : 'fail',
            label: models.length > 0 ? `${String(models.length)} models are available` : 'no models are available',
            ...(models.length === 0 ? { detail: 'Configure an OpenCode provider/auth inside the sandbox home, then restart the agent service.' } : {}),
          })
        } catch (error) {
          checks.push({
            id: 'models', status: 'fail', label: 'model catalog is unavailable',
            detail: error instanceof Error ? error.message : String(error),
          })
        }
      }
    } else {
      checks.push({ id: 'endpoint', status: 'fail', label: 'agent endpoint is unavailable' })
    }
    return {
      credentialAvailable,
      checks,
      models,
      modelDiscovery: true,
      supportsModelOverride: true,
      ...(info === undefined ? {} : { info }),
    }
  }

  private async sidecarDiagnostics(context: SandboxDriverAgentContext): Promise<SandboxDriverDiagnostics> {
    const { sandbox, broker } = context
    const checks: AgentDiagnosticCheckView[] = []
    let credentialAvailable = false
    try {
      const credential = await this.readCredential(broker, sandbox.name)
      credentialAvailable = credential.password !== ''
      checks.push({ id: 'credential', status: 'ok', label: 'OpenCode sidecar service credential is readable' })
    } catch (error) {
      checks.push({
        id: 'credential', status: 'warn', label: 'OpenCode service credential cannot be read',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
    let health: Awaited<ReturnType<RuntimeHttpClient['health']>> | undefined
    try {
      health = await this.sidecarClient(sandbox).health()
      checks.push({
        id: 'runtime',
        status: health.ok ? 'ok' : 'fail',
        label: health.ok ? 'OpenCode runtime sidecar is reachable' : 'OpenCode runtime sidecar is unavailable',
        ...(health.detail === undefined ? {} : { detail: health.detail }),
      })
    } catch (error) {
      checks.push({
        id: 'runtime', status: 'fail', label: 'OpenCode runtime sidecar is unreachable',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
    let hostToolsAvailable = false
    if (health?.ok === true) {
      try {
        const capabilities = await this.sidecarClient(sandbox).capabilities()
        hostToolsAvailable = capabilities.capabilities.includes('tools.host-mediated')
      } catch {
        hostToolsAvailable = false
      }
    }
    let models: readonly AgentModelOptionView[] = []
    if (health?.ok === true) {
      try {
        models = await this.sidecarClient(sandbox).listModels()
        checks.push({
          id: 'models',
          status: models.length > 0 ? 'ok' : 'fail',
          label: models.length > 0 ? `${String(models.length)} OpenCode models are available` : 'no OpenCode models are available',
          ...(models.length === 0 ? { detail: 'Configure an OpenCode provider/auth inside the sandbox home, then restart the agent service.' } : {}),
        })
      } catch (error) {
        checks.push({
          id: 'models', status: 'fail', label: 'OpenCode model catalog is unavailable',
          detail: error instanceof Error ? error.message : String(error),
        })
      }
    }
    checks.push({
      id: 'team-tools',
      status: hostToolsAvailable ? 'ok' : 'warn',
      label: hostToolsAvailable
        ? 'host-mediated Team MCP tools are configured by the OpenCode sidecar'
        : 'OpenCode sidecar did not advertise host-mediated Team MCP tools',
    })
    return {
      credentialAvailable,
      checks,
      models,
      modelDiscovery: true,
      supportsModelOverride: true,
      info: {
        adapter: 'opencode',
        runtime: 'she-runtime-sidecar',
        protocolVersion: SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
        ...(health?.version === undefined ? {} : { version: health.version }),
      },
    }
  }
}
