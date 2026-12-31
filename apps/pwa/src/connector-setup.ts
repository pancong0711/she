/** Pure helpers for prefilled and conflict-free connector drafts. */

export type ConnectorChannel = 'feishu' | 'dingtalk' | 'dws'

export const DEFAULT_CONNECTOR_ID = 'feishu-owner'
export const DEFAULT_CONNECTOR_PORT = 9090
export const DEFAULT_CONNECTOR_CAPABILITIES = 'text.inbound, text.outbound, card.outbound'

export const CONNECTOR_CHANNEL_DEFAULTS = Object.freeze({
  feishu: Object.freeze({
    connectorId: 'feishu-owner',
    port: 9090,
    capabilities: 'text.inbound, text.outbound, card.outbound',
  }),
  dingtalk: Object.freeze({
    connectorId: 'dingtalk-owner',
    port: 9190,
    capabilities: 'text.inbound, text.outbound, markdown.outbound',
  }),
  dws: Object.freeze({
    connectorId: 'dws-owner',
    port: 9290,
    capabilities: 'text.inbound, text.outbound, markdown.outbound',
  }),
} as const)

export function connectorChannelDefaults(channel: ConnectorChannel | string) {
  if (channel === 'dingtalk') return CONNECTOR_CHANNEL_DEFAULTS.dingtalk
  if (channel === 'dws') return CONNECTOR_CHANNEL_DEFAULTS.dws
  return CONNECTOR_CHANNEL_DEFAULTS.feishu
}

export interface ConnectorDraftIdentity {
  id: string
  statusEndpoint: string
  envFile: string
}

export interface ConnectorSetupDefaults {
  readonly schema?: 1
  readonly connectorId: string
  readonly label: string
  readonly channel: string
  readonly statusEndpoint?: string
  readonly processMode: 'companion-managed' | 'external'
  readonly envFile: string
  readonly envRoot: string
  readonly restartPolicy: 'never' | 'on-failure'
  readonly restartDelayMs: number
  readonly capabilities: readonly string[]
  readonly enabled: boolean
}

export function localDatePrefix(date = new Date()): string {
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}${month}${day}`
}

export function safeConnectorId(value: string, fallback = DEFAULT_CONNECTOR_ID): string {
  const normalized = String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return normalized === '' ? fallback : normalized.slice(0, 120)
}

export function uniqueConnectorId(base: string, used: ReadonlySet<string>, fallback = DEFAULT_CONNECTOR_ID): string {
  const normalized = safeConnectorId(base, fallback)
  if (!used.has(normalized)) return normalized
  let suffix = 2
  while (used.has(`${normalized}-${String(suffix)}`)) suffix += 1
  return `${normalized}-${String(suffix)}`
}

export function connectorEnvFileName(connectorId: string, date = new Date()): string {
  return `${localDatePrefix(date)}-${safeConnectorId(connectorId)}.env`
}

export function connectorEnvFile(envRoot: string, connectorId: string, date = new Date(), used: ReadonlySet<string> = new Set(), fallback = DEFAULT_CONNECTOR_ID): string {
  const root = String(envRoot ?? '').trim().replace(/\/+$/, '')
  const base = `${root}/${connectorEnvFileName(connectorId === '' ? fallback : connectorId, date)}`
  if (!used.has(base)) return base
  let suffix = 2
  while (used.has(`${base.slice(0, -4)}-${String(suffix)}.env`)) suffix += 1
  return `${base.slice(0, -4)}-${String(suffix)}.env`
}

function endpointPort(endpoint: string): number | undefined {
  try {
    const url = new URL(endpoint)
    const port = Number(url.port)
    return Number.isInteger(port) && port > 0 ? port : undefined
  } catch {
    return undefined
  }
}

export function usedConnectorPorts(rows: readonly Pick<ConnectorDraftIdentity, 'statusEndpoint'>[]): Set<number> {
  const ports = new Set<number>()
  for (const row of rows) {
    const port = endpointPort(row.statusEndpoint)
    if (port !== undefined) ports.add(port)
  }
  return ports
}

export function nextConnectorPort(used: ReadonlySet<number>, start = DEFAULT_CONNECTOR_PORT): number {
  let port = start
  while (used.has(port)) port += 1
  return port
}

export function nextConnectorEndpoint(rows: readonly Pick<ConnectorDraftIdentity, 'statusEndpoint'>[], start = DEFAULT_CONNECTOR_PORT): string {
  return `http://127.0.0.1:${String(nextConnectorPort(usedConnectorPorts(rows), start))}/status`
}

function uniqueEndpoint(endpoint: string, used: ReadonlySet<number>, start: number): string {
  const port = endpointPort(endpoint)
  if (port === undefined) return `http://127.0.0.1:${String(nextConnectorPort(used, start))}/status`
  if (!used.has(port)) return endpoint
  try {
    const url = new URL(endpoint)
    url.port = String(nextConnectorPort(used, start))
    return url.toString()
  } catch {
    return `http://127.0.0.1:${String(nextConnectorPort(used, start))}/status`
  }
}

/**
 * Resolve duplicate ids, status ports and env paths in-place for the PWA form.
 * User-supplied values are preserved unless they conflict with an earlier row.
 */
export function normalizeConnectorDrafts<T extends ConnectorDraftIdentity>(
  rows: readonly T[],
  options: { readonly envRoot: string; readonly date?: Date; readonly basePort?: number },
): T[] {
  const usedIds = new Set<string>()
  const usedEndpoints = new Set<number>()
  const usedEnvFiles = new Set<string>()
  const date = options.date ?? new Date()
  return rows.map((row, index) => {
    const channelDefaults = connectorChannelDefaults('channel' in row && typeof row.channel === 'string' ? row.channel : 'feishu')
    const rowBasePort = options.basePort ?? channelDefaults.port
    const isDws = 'channel' in row && (row as { channel?: string }).channel === 'dws'
    const fallbackId = channelDefaults.connectorId
    const id = uniqueConnectorId(row.id === '' ? (index === 0 ? fallbackId : `${fallbackId}-${String(index + 1)}`) : row.id, usedIds, fallbackId)
    usedIds.add(id)
    const requestedEndpoint = String(row.statusEndpoint ?? '').trim()
    const statusEndpoint = isDws && requestedEndpoint === ''
      ? ''
      : uniqueEndpoint(requestedEndpoint, usedEndpoints, rowBasePort)
    const resolvedPort = endpointPort(statusEndpoint)
    if (resolvedPort !== undefined) usedEndpoints.add(resolvedPort)
    const requestedEnvFile = String(row.envFile ?? '').trim()
    const envRoot = String(options.envRoot ?? '').trim().replace(/[\\/]+$/, '')
    const insideManagedRoot = envRoot !== '' && (
      requestedEnvFile.startsWith(`${envRoot}/`) || requestedEnvFile.startsWith(`${envRoot}\\`)
    )
    const validRequestedEnvFile = requestedEnvFile !== ''
      && requestedEnvFile.endsWith('.env')
      && insideManagedRoot
      && !usedEnvFiles.has(requestedEnvFile)
    let envFile = validRequestedEnvFile
      ? requestedEnvFile
      : connectorEnvFile(options.envRoot, id, date, usedEnvFiles)
    if (usedEnvFiles.has(envFile)) envFile = connectorEnvFile(options.envRoot, id, date, usedEnvFiles)
    usedEnvFiles.add(envFile)
    return { ...row, id, statusEndpoint, envFile }
  })
}
