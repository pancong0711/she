/** Explicit conversation/user -> secretary agent routing for gateway messages. */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { GatewayMessageEvent } from '@she/protocol'

export interface SecretaryRoute {
  readonly id: string
  /** Stable connector instance identity. Takes precedence over channel-only routes. */
  readonly connectorId?: string
  readonly channel?: string
  readonly externalUserId?: string
  readonly conversationKey?: string
  readonly workspaceKey?: string
  readonly agentId: string
  readonly enabled?: boolean
}

export interface SecretaryRoutesConfig {
  readonly schema: 1
  readonly defaultAgentId?: string
  readonly defaultWorkspaceKey?: string
  readonly routes: readonly SecretaryRoute[]
}

export interface SecretaryRouteResolution {
  readonly agentId?: string
  readonly workspaceKey?: string
  readonly routeId?: string
}

type UnknownRecord = Record<string, unknown>

function asRecord(value: unknown, label: string): UnknownRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  return value as UnknownRecord
}

function optionalText(value: unknown, label: string, maxLength = 500): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error(`${label} must be a string`)
  const text = value.trim()
  if (text === '') return undefined
  if (text.length > maxLength) throw new Error(`${label} is too long`)
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new Error(`${label} must not contain control characters`)
  return text
}

function requiredText(value: unknown, label: string, maxLength = 500): string {
  const text = optionalText(value, label, maxLength)
  if (text === undefined) throw new Error(`${label} is required`)
  return text
}

function normalizeRoute(value: unknown, index: number): SecretaryRoute {
  const record = asRecord(value, `routes[${String(index)}]`)
  const id = optionalText(record.id, `routes[${String(index)}].id`, 120)
    ?? `route-${String(index + 1)}`
  const connectorId = optionalText(record.connectorId, `routes[${String(index)}].connectorId`, 160)
  const channel = optionalText(record.channel, `routes[${String(index)}].channel`, 80)
  const externalUserId = optionalText(record.externalUserId, `routes[${String(index)}].externalUserId`, 300)
  const conversationKey = optionalText(record.conversationKey, `routes[${String(index)}].conversationKey`, 500)
  if (externalUserId === undefined && conversationKey === undefined) {
    throw new Error(`routes[${String(index)}] must define externalUserId or conversationKey`)
  }
  return {
    id,
    ...(connectorId === undefined ? {} : { connectorId }),
    ...(channel === undefined ? {} : { channel }),
    ...(externalUserId === undefined ? {} : { externalUserId }),
    ...(conversationKey === undefined ? {} : { conversationKey }),
    ...(optionalText(record.workspaceKey, `routes[${String(index)}].workspaceKey`, 300) === undefined
      ? {}
      : { workspaceKey: optionalText(record.workspaceKey, `routes[${String(index)}].workspaceKey`, 300) as string }),
    agentId: requiredText(record.agentId, `routes[${String(index)}].agentId`, 300),
    enabled: record.enabled === undefined ? true : record.enabled === true,
  }
}

/** Parse and validate one secretary-routes.json document. */
export function parseSecretaryRoutesConfig(value: unknown): SecretaryRoutesConfig {
  const record = asRecord(value, 'secretary routes')
  if (record.schema !== 1) throw new Error('secretary routes schema must be 1')
  if (!Array.isArray(record.routes)) throw new Error('secretary routes routes must be an array')
  const routes = record.routes.map((route, index) => normalizeRoute(route, index))
  const seen = new Set<string>()
  const activeAgents = new Set<string>()
  for (const route of routes) {
    const keys = [
      route.connectorId === undefined ? undefined : `connector:${route.connectorId}`,
      route.channel === undefined ? undefined : `channel:${route.channel}`,
      route.externalUserId === undefined ? undefined : `user:${route.externalUserId}`,
      route.conversationKey === undefined ? undefined : `conversation:${route.conversationKey}`,
    ].filter((item): item is string => item !== undefined)
    const selector = keys.join('|')
    if (seen.has(selector)) throw new Error(`duplicate secretary route selector: ${selector}`)
    seen.add(selector)
    if (route.enabled !== false) {
      if (activeAgents.has(route.agentId)) {
        throw new Error(`agent already has an active app connection: ${route.agentId}`)
      }
      activeAgents.add(route.agentId)
    }
  }
  const defaultAgentId = optionalText(record.defaultAgentId, 'defaultAgentId', 300)
  const defaultWorkspaceKey = optionalText(record.defaultWorkspaceKey, 'defaultWorkspaceKey', 300)
  return {
    schema: 1,
    ...(defaultAgentId === undefined ? {} : { defaultAgentId }),
    ...(defaultWorkspaceKey === undefined ? {} : { defaultWorkspaceKey }),
    routes,
  }
}

function channelOf(message: GatewayMessageEvent): string | undefined {
  const extensions = message.extensions as UnknownRecord | undefined
  if (extensions === undefined) return undefined
  if (typeof extensions.channel === 'string' && extensions.channel.trim() !== '') return extensions.channel.trim()
  for (const candidate of ['feishu', 'dingtalk', 'wechat-work', 'wecom']) {
    if (typeof extensions[candidate] === 'object' && extensions[candidate] !== null) return candidate
  }
  return undefined
}

/**
 * Resolve one inbound gateway message to a secretary agent.
 *
 * Precedence is intentionally narrow:
 *   1. channel + external actor id
 *   2. conversation key
 *   3. configured default agent
 *
 * A route is never inferred from prompt text. Routing stays in SHE, not in the
 * channel connector or the agent.
 */
export class SecretaryRouter {
  private config: SecretaryRoutesConfig

  constructor(config: SecretaryRoutesConfig) {
    this.config = config
  }

  /** Return a detached JSON-safe snapshot for read APIs and the PWA. */
  snapshot(): SecretaryRoutesConfig {
    return JSON.parse(JSON.stringify(this.config)) as SecretaryRoutesConfig
  }

  /** Replace the live route table after the persisted file was updated. */
  replace(config: SecretaryRoutesConfig): void {
    this.config = config
  }

  resolve(message: GatewayMessageEvent): SecretaryRouteResolution {
    const connectorId = message.connectorId?.trim()
    const channel = channelOf(message)
    const externalUserId = message.actor.id.trim()
    const conversationKey = message.conversation.id.trim()
    const candidates = this.config.routes.filter(route => route.enabled !== false)
    const specificity = (route: SecretaryRoute): number =>
      (route.connectorId === undefined ? 0 : 100)
      + (route.channel === undefined ? 0 : 10)
      + (route.externalUserId === undefined ? 0 : 1)
      + (route.conversationKey === undefined ? 0 : 1)
    const connectorMatches = (route: SecretaryRoute): boolean =>
      connectorId === undefined ? route.connectorId === undefined : route.connectorId === undefined || route.connectorId === connectorId
    const exact = candidates
      .filter(route =>
        route.externalUserId !== undefined
        && route.externalUserId === externalUserId
        && connectorMatches(route)
        && (route.channel === undefined || route.channel === channel),
      )
      .sort((left, right) => specificity(right) - specificity(left))[0]
    const byConversation = candidates
      .filter(route =>
        route.conversationKey !== undefined
        && route.conversationKey === conversationKey
        && connectorMatches(route)
        && (route.channel === undefined || route.channel === channel),
      )
      .sort((left, right) => specificity(right) - specificity(left))[0]
    const selected = exact ?? byConversation
    if (selected !== undefined) {
      return {
        agentId: selected.agentId,
        ...(selected.workspaceKey === undefined ? {} : { workspaceKey: selected.workspaceKey }),
        routeId: selected.id,
      }
    }
    return {
      ...(this.config.defaultAgentId === undefined ? {} : { agentId: this.config.defaultAgentId }),
      ...(this.config.defaultWorkspaceKey === undefined ? {} : { workspaceKey: this.config.defaultWorkspaceKey }),
    }
  }
}

/** Load secretary routes; a missing file means "no explicit route configured". */
export async function loadSecretaryRouter(path: string): Promise<SecretaryRouter> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return new SecretaryRouter({ schema: 1, routes: [] })
    }
    throw new Error(`secretary routes could not be read: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    return new SecretaryRouter(parseSecretaryRoutesConfig(JSON.parse(text)))
  } catch (error) {
    throw new Error(`secretary routes are invalid: ${error instanceof Error ? error.message : String(error)}`)
  }
}


/** Atomically persist a secretary route table with owner-only permissions. */
export async function writeSecretaryRoutesConfig(path: string, value: unknown): Promise<SecretaryRoutesConfig> {
  const config = parseSecretaryRoutesConfig(value)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, path)
  return config
}
