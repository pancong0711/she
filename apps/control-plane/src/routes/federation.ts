/** Team federation link management and Secretary↔Secretary messaging. */

import { sheError } from '@she/protocol'
import type {
  CreateTeamFederationLinkRequest,
  SendFederatedCoordinationRequest,
  SendFederatedCoordinationResult,
  TeamFederationKindView,
  TeamFederationLinkView,
  UpdateTeamFederationLinkRequest,
} from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface FederationRouteHandlers {
  listLinks(query: { readonly sourceGroupId?: string; readonly targetGroupId?: string }): Promise<readonly TeamFederationLinkView[]> | readonly TeamFederationLinkView[]
  createLink(input: CreateTeamFederationLinkRequest): Promise<TeamFederationLinkView>
  updateLink(linkId: string, input: UpdateTeamFederationLinkRequest): Promise<TeamFederationLinkView>
  revokeLink(linkId: string): Promise<TeamFederationLinkView>
  send(input: SendFederatedCoordinationRequest): Promise<SendFederatedCoordinationResult>
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

const KINDS: readonly TeamFederationKindView[] = ['coordination.request', 'coordination.response', 'coordination.notice']

function kinds(value: unknown): readonly TeamFederationKindView[] | undefined {
  if (!Array.isArray(value) || value.some(item => !KINDS.includes(item as TeamFederationKindView))) return undefined
  return value as readonly TeamFederationKindView[]
}

function createLinkRequest(value: unknown): CreateTeamFederationLinkRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  const sourceGroupId = text(input.sourceGroupId)
  const targetGroupId = text(input.targetGroupId)
  if (sourceGroupId === undefined || targetGroupId === undefined) return undefined
  if (input.allowedKinds !== undefined && kinds(input.allowedKinds) === undefined) return undefined
  return {
    sourceGroupId,
    targetGroupId,
    ...(input.allowedKinds === undefined ? {} : { allowedKinds: kinds(input.allowedKinds)! }),
  }
}

function updateLinkRequest(value: unknown): UpdateTeamFederationLinkRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  if (input.allowedKinds !== undefined && kinds(input.allowedKinds) === undefined) return undefined
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') return undefined
  if (input.allowedKinds === undefined && input.enabled === undefined) return undefined
  return {
    ...(input.allowedKinds === undefined ? {} : { allowedKinds: kinds(input.allowedKinds)! }),
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
  }
}

function sendRequest(value: unknown): SendFederatedCoordinationRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  const requestId = text(input.requestId)
  const senderAgentId = text(input.senderAgentId)
  const sourceGroupId = text(input.sourceGroupId)
  const targetGroupId = text(input.targetGroupId)
  const textValue = typeof input.text === 'string' && input.text.trim() !== '' ? input.text : undefined
  if (requestId === undefined || senderAgentId === undefined || sourceGroupId === undefined || targetGroupId === undefined || textValue === undefined) return undefined
  if (!KINDS.includes(input.kind as TeamFederationKindView)) return undefined
  if (input.senderSessionId !== undefined && typeof input.senderSessionId !== 'string') return undefined
  if (input.priority !== undefined && input.priority !== 'normal' && input.priority !== 'high' && input.priority !== 'urgent') return undefined
  if (input.topicId !== undefined && typeof input.topicId !== 'string') return undefined
  if (input.replyToMessageId !== undefined && typeof input.replyToMessageId !== 'string') return undefined
  return {
    requestId,
    senderAgentId,
    sourceGroupId,
    targetGroupId,
    kind: input.kind as TeamFederationKindView,
    text: textValue,
    ...(input.senderSessionId === undefined ? {} : { senderSessionId: input.senderSessionId }),
    ...(input.priority === undefined ? {} : { priority: input.priority }),
    ...(input.topicId === undefined ? {} : { topicId: input.topicId }),
    ...(input.replyToMessageId === undefined ? {} : { replyToMessageId: input.replyToMessageId }),
  }
}

export async function handleFederationRoutes(
  context: RouteContext,
  handlers: FederationRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  if (!url.pathname.startsWith('/v1/team-federation')) return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'team federation is not configured')))
    return true
  }
  const writeError = (error: unknown): void => {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }

  if (url.pathname === '/v1/team-federation-links') {
    if (request.method === 'GET') {
      try {
        jsonWrite(response, 200, resultOk(await handlers.listLinks({
          ...(url.searchParams.get('sourceGroupId')?.trim() ? { sourceGroupId: url.searchParams.get('sourceGroupId')!.trim() } : {}),
          ...(url.searchParams.get('targetGroupId')?.trim() ? { targetGroupId: url.searchParams.get('targetGroupId')!.trim() } : {}),
        })))
      } catch (error) {
        writeError(error)
      }
      return true
    }
    if (request.method === 'POST') {
      const body = createLinkRequest(await readJson())
      if (body === undefined) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid team federation link request')))
        return true
      }
      try {
        jsonWrite(response, 200, resultOk(await handlers.createLink(body)))
      } catch (error) {
        writeError(error)
      }
      return true
    }
  }

  const revokeMatch = /^\/v1\/team-federation-links\/([^/]+)\/revoke$/.exec(url.pathname)
  if (revokeMatch !== null && request.method === 'POST') {
    try {
      jsonWrite(response, 200, resultOk(await handlers.revokeLink(decodeURIComponent(revokeMatch[1] ?? ''))))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const linkMatch = /^\/v1\/team-federation-links\/([^/]+)$/.exec(url.pathname)
  if (linkMatch !== null && request.method === 'PATCH') {
    const body = updateLinkRequest(await readJson())
    if (body === undefined) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid team federation link update')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.updateLink(decodeURIComponent(linkMatch[1] ?? ''), body)))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  if (url.pathname === '/v1/team-federation/messages' && request.method === 'POST') {
    const body = sendRequest(await readJson())
    if (body === undefined) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid federated coordination request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.send(body)))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  jsonWrite(response, 404, resultErr(sheError('not_found', 'team federation endpoint not found')))
  return true
}
