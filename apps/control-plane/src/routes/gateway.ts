/** gateway.v1 handshake, command, message, interaction and snapshot routes. */

import type {
  CapabilitySet,
  GatewayCommandRequest,
  GatewayInteractionRequest,
  GatewayMessageRequest,
  GatewaySnapshot,
  GatewayWelcome,
} from '@she/protocol'
import { GATEWAY_PROTOCOL_VERSION, sheError } from '@she/protocol'
import { asSheError, domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { ControlPlaneAuthContext, RouteContext } from './types.js'

export interface GatewayRouteHandlers {
  readonly message: (input: GatewayMessageRequest['message'], auth?: ControlPlaneAuthContext) => Promise<unknown>
  readonly command: (input: GatewayCommandRequest['command'], auth?: ControlPlaneAuthContext) => Promise<unknown>
  readonly interaction: (input: GatewayInteractionRequest['interaction']) => Promise<unknown>
  readonly snapshot: () => Promise<GatewaySnapshot>
}

export interface GatewayRouteOptions {
  readonly serverVersion: string
  readonly capabilities: CapabilitySet
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function isAttachmentRefList(value: unknown): boolean {
  if (!Array.isArray(value)) return false
  return value.every(item => isRecord(item)
    && nonEmptyString(item.id)
    && nonEmptyString(item.fileName)
    && typeof item.bytes === 'number'
    && Number.isSafeInteger(item.bytes)
    && item.bytes >= 0)
}

function hasActorAndConversation(value: Record<string, unknown>): boolean {
  return isRecord(value.actor)
    && nonEmptyString(value.actor.id)
    && isRecord(value.conversation)
    && nonEmptyString(value.conversation.id)
}

function isCommandRequest(value: unknown): value is GatewayCommandRequest['command'] {
  return isRecord(value)
    && value.kind === 'command'
    && nonEmptyString(value.requestId)
    && nonEmptyString(value.rawCommand)
    && (value.connectorId === undefined || typeof value.connectorId === 'string')
    && (value.attachments === undefined || isAttachmentRefList(value.attachments))
    && hasActorAndConversation(value)
}

function isInteractionRequest(value: unknown): value is GatewayInteractionRequest['interaction'] {
  return isRecord(value)
    && value.kind === 'interaction'
    && nonEmptyString(value.requestId)
    && nonEmptyString(value.interactionId)
    && (value.connectorId === undefined || typeof value.connectorId === 'string')
    && hasActorAndConversation(value)
    && isRecord(value.values)
}

export async function handleGatewayRoutes(
  context: RouteContext,
  handlers: GatewayRouteHandlers,
  options: GatewayRouteOptions,
  auth?: ControlPlaneAuthContext,
): Promise<boolean> {
  const { request, response, url, readJson } = context

  if (request.method === 'POST' && url.pathname === '/v1/hello') {
    const hello = await readJson() as { protocolVersions?: unknown }
    if (!Array.isArray(hello.protocolVersions) || !hello.protocolVersions.includes(GATEWAY_PROTOCOL_VERSION)) {
      jsonWrite(response, 400, resultErr(sheError('protocol_mismatch', 'gateway.v1 is required')))
      return true
    }
    const welcome: GatewayWelcome = {
      protocolVersion: GATEWAY_PROTOCOL_VERSION,
      serverVersion: options.serverVersion,
      capabilities: options.capabilities,
    }
    jsonWrite(response, 200, welcome)
    return true
  }

  if (request.method === 'POST' && url.pathname === '/v1/messages') {
    const body = await readJson() as Partial<GatewayMessageRequest>
    if (body.protocolVersion !== GATEWAY_PROTOCOL_VERSION
      || body.message === undefined
      || body.message.kind !== 'message'
      || typeof body.message.text !== 'string'
      || (body.message.text.trim() === ''
        && !(Array.isArray(body.message.attachments) && body.message.attachments.length > 0))
      || (body.message.attachments !== undefined && !isAttachmentRefList(body.message.attachments))
      || typeof body.message.requestId !== 'string'
      || body.message.requestId.trim() === ''
      || body.message.actor === undefined
      || typeof body.message.actor.id !== 'string'
      || body.message.actor.id.trim() === ''
      || body.message.conversation === undefined
      || typeof body.message.conversation.id !== 'string'
      || body.message.conversation.id.trim() === '') {
      jsonWrite(response, 400, resultErr(sheError('protocol_mismatch', 'invalid message request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.message(body.message, auth)))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  if (request.method === 'POST' && url.pathname === '/v1/commands') {
    const body = await readJson()
    if (!isRecord(body)
      || body.protocolVersion !== GATEWAY_PROTOCOL_VERSION
      || !isCommandRequest(body.command)) {
      jsonWrite(response, 400, resultErr(sheError('protocol_mismatch', 'invalid command request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.command(body.command, auth)))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  if (request.method === 'POST' && url.pathname === '/v1/interactions') {
    const body = await readJson()
    if (!isRecord(body)
      || body.protocolVersion !== GATEWAY_PROTOCOL_VERSION
      || !isInteractionRequest(body.interaction)) {
      jsonWrite(response, 400, resultErr(sheError('protocol_mismatch', 'invalid interaction request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.interaction(body.interaction)))
    } catch (error) {
      const mapped = domainErrorToHttp(error)
      jsonWrite(response, mapped.status, resultErr(mapped.error))
    }
    return true
  }

  if (request.method === 'GET' && url.pathname === '/v1/snapshot') {
    try {
      jsonWrite(response, 200, resultOk(await handlers.snapshot()))
    } catch (error) {
      jsonWrite(response, 500, resultErr(asSheError(error)))
    }
    return true
  }

  return false
}
