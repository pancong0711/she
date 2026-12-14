/** Durable Secretary/Worker coordination messages within a TeamGroup. */

import { sheError } from '@she/protocol'
import type { SendCoordinationRequest, SendCoordinationResult } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface CoordinationRouteHandlers {
  send(input: SendCoordinationRequest): Promise<SendCoordinationResult>
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function sendRequest(value: unknown): SendCoordinationRequest | undefined {
  const input = record(value)
  if (input === undefined) return undefined
  if (typeof input.requestId !== 'string' || input.requestId.trim() === '') return undefined
  if (typeof input.senderAgentId !== 'string' || input.senderAgentId.trim() === '') return undefined
  if (input.senderSessionId !== undefined && typeof input.senderSessionId !== 'string') return undefined
  if (typeof input.groupId !== 'string' || input.groupId.trim() === '') return undefined
  if (input.kind !== 'coordination.request' && input.kind !== 'coordination.response' && input.kind !== 'coordination.notice' && input.kind !== 'user.escalation') return undefined
  if (typeof input.text !== 'string' || input.text.trim() === '') return undefined
  if (input.priority !== undefined && input.priority !== 'normal' && input.priority !== 'high' && input.priority !== 'urgent') return undefined
  if (input.topicId !== undefined && typeof input.topicId !== 'string') return undefined
  if (input.taskId !== undefined && typeof input.taskId !== 'string') return undefined
  if (input.replyToMessageId !== undefined && typeof input.replyToMessageId !== 'string') return undefined
  if (input.threadId !== undefined && typeof input.threadId !== 'string') return undefined
  const target = record(input.target)
  if (target === undefined || (target.kind !== 'agent' && target.kind !== 'group')) return undefined
  if (target.kind === 'agent') {
    if (typeof target.agentId !== 'string' || target.agentId.trim() === '') return undefined
    if (target.sessionId !== undefined && typeof target.sessionId !== 'string') return undefined
  } else if (typeof target.groupId !== 'string' || target.groupId.trim() === '') {
    return undefined
  }
  const targetAgentId = typeof target.agentId === 'string' ? target.agentId.trim() : ''
  const targetGroupId = typeof target.groupId === 'string' ? target.groupId.trim() : ''
  return {
    requestId: input.requestId.trim(),
    senderAgentId: input.senderAgentId.trim(),
    groupId: input.groupId.trim(),
    target: target.kind === 'agent'
      ? {
          kind: 'agent',
          agentId: targetAgentId,
          ...(target.sessionId === undefined ? {} : { sessionId: String(target.sessionId) }),
        }
      : { kind: 'group', groupId: targetGroupId },
    kind: input.kind,
    text: input.text,
    ...(input.senderSessionId === undefined ? {} : { senderSessionId: input.senderSessionId }),
    ...(input.priority === undefined ? {} : { priority: input.priority }),
    ...(input.topicId === undefined ? {} : { topicId: input.topicId }),
    ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
    ...(input.replyToMessageId === undefined ? {} : { replyToMessageId: input.replyToMessageId }),
    ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
  }
}

export async function handleCoordinationRoutes(
  context: RouteContext,
  handlers: CoordinationRouteHandlers | undefined,
): Promise<boolean> {
  const { request, response, url, readJson } = context
  if (url.pathname !== '/v1/coordinations') return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'coordination messaging is not configured')))
    return true
  }
  if (request.method !== 'POST') {
    jsonWrite(response, 405, resultErr(sheError('invalid_request', 'method not allowed')))
    return true
  }
  const body = sendRequest(await readJson())
  if (body === undefined) {
    jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid coordination request')))
    return true
  }
  try {
    jsonWrite(response, 200, resultOk(await handlers.send(body)))
  } catch (error) {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }
  return true
}
