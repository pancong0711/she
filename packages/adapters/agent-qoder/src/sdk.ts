/** Minimal dynamic loader and auth resolver for the proprietary Qoder Agent SDK. */

export interface QoderSdkQuery {
  interrupt?(): Promise<unknown>
  [Symbol.asyncIterator](): AsyncIterator<unknown>
}

export type QoderSdkQueryFn = (params: {
  readonly prompt: string
  readonly options: Readonly<Record<string, unknown>>
}) => QoderSdkQuery

export interface QoderSdkTool {
  readonly name: string
  readonly description: string
  readonly inputSchema: unknown
  readonly handler: (input: Record<string, unknown>) => Promise<unknown>
}

export interface QoderSdkModule {
  readonly query: QoderSdkQueryFn
  /** In-process MCP server support (available in supported SDK builds). */
  readonly createSdkMcpServer?: (input: Readonly<Record<string, unknown>>) => unknown
  readonly tool?: (name: string, description: string, inputSchema: unknown, handler: (input: Record<string, unknown>) => Promise<unknown>) => QoderSdkTool
  readonly accessToken?: (token: string) => unknown
  readonly accessTokenFromEnv?: (envVar?: string) => unknown
  readonly qodercliAuth?: () => unknown
  readonly serviceAccount?: (input: Readonly<Record<string, unknown>>) => unknown
  readonly serviceAccountFromEnv?: (envVar?: string) => unknown
  readonly jobToken?: (fetchJobToken: unknown) => unknown
  readonly deleteSession?: (sessionId: string) => Promise<void>
}

const SDK_SPECIFIER = '@qodercn-ai/qodercn-agent-sdk'

/** Keep TypeScript from requiring the proprietary peer package at build time. */
const dynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<QoderSdkModule>

export async function loadQoderSdk(): Promise<QoderSdkModule> {
  return await dynamicImport(SDK_SPECIFIER)
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/**
 * Resolve the bridge auth mode.
 *
 * Supported modes:
 * - `qodercli` (default): reuse the sandbox-local qoderclicn login state.
 * - `pat-env`: read a PAT from QODER_BRIDGE_PAT_ENV or QODERCN_PERSONAL_ACCESS_TOKEN.
 * - `service-account-env`: read an SA key from QODER_BRIDGE_SERVICE_ACCOUNT_ENV
 *   or QODERCN_SERVICE_ACCOUNT_KEY.
 * - `host-service-account`: call a host token endpoint and return a short-lived
 *   SAT from `fetchServiceAccountToken`. The SA key never enters the sandbox.
 */
export async function resolveQoderAuth(sdk: QoderSdkModule): Promise<unknown> {
  const mode = (process.env.QODER_BRIDGE_AUTH ?? 'qodercli').trim().toLowerCase()
  if (mode === 'qodercli') {
    if (typeof sdk.qodercliAuth !== 'function') throw new Error('Qoder SDK does not expose qodercliAuth()')
    return sdk.qodercliAuth()
  }
  if (mode === 'pat-env' || mode === 'access-token-env') {
    if (typeof sdk.accessTokenFromEnv !== 'function') throw new Error('Qoder SDK does not expose accessTokenFromEnv()')
    return sdk.accessTokenFromEnv(process.env.QODER_BRIDGE_PAT_ENV ?? undefined)
  }
  if (mode === 'service-account-env') {
    if (typeof sdk.serviceAccountFromEnv !== 'function') throw new Error('Qoder SDK does not expose serviceAccountFromEnv()')
    return sdk.serviceAccountFromEnv(process.env.QODER_BRIDGE_SERVICE_ACCOUNT_ENV ?? undefined)
  }
  if (mode === 'host-service-account') {
    if (typeof sdk.serviceAccount !== 'function') throw new Error('Qoder SDK does not expose serviceAccount()')
    const endpoint = process.env.QODER_BRIDGE_TOKEN_URL?.trim()
    if (endpoint === undefined || endpoint === '') throw new Error('QODER_BRIDGE_TOKEN_URL is required for host-service-account auth')
    return sdk.serviceAccount({
      fetchServiceAccountToken: async () => {
        const headers: Record<string, string> = { accept: 'application/json' }
        const bearer = process.env.QODER_BRIDGE_TOKEN_BEARER?.trim()
        if (bearer !== undefined && bearer !== '') headers.authorization = `Bearer ${bearer}`
        const response = await fetch(endpoint, { headers, signal: AbortSignal.timeout(10_000), redirect: 'error' })
        if (!response.ok) throw new Error(`Qoder host token endpoint returned HTTP ${String(response.status)}`)
        const body = await response.json() as Record<string, unknown>
        const token = typeof body.access_token === 'string'
          ? body.access_token
          : typeof body.token === 'string' ? body.token : undefined
        if (token === undefined || token === '') throw new Error('Qoder host token endpoint did not return an access token')
        const expiresAt = positiveInteger(body.expires_at)
        const expiresIn = positiveInteger(body.expires_in)
        return {
          token,
          ...(expiresAt === undefined
            ? (expiresIn === undefined ? {} : { expiresAt: Date.now() + expiresIn * 1000 })
            : { expiresAt }),
        }
      },
    })
  }
  throw new Error(`unsupported QODER_BRIDGE_AUTH mode: ${mode}`)
}
