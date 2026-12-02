/** Agent registry, diagnostics and session-list HTTP routes. */

import type {
  AgentDiagnosticsView,
  AgentInstanceView,
  AgentSessionView,
  ClearTopicHistoryResultView,
  ReplySessionInteractionRequest,
  SessionTranscriptView,
  UpdateAgentRegistrationRequest,
} from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import { isUpdateAgentRequest } from '../http/validation.js'
import type { RouteContext } from './types.js'

export interface AgentRouteHandlers {
  listAgents(): Promise<readonly AgentInstanceView[]>
  updateAgent(agentId: string, input: UpdateAgentRegistrationRequest): Promise<AgentInstanceView | undefined>
  refreshAgentHealth(agentId: string): Promise<AgentInstanceView | undefined>
  getAgentDiagnostics(agentId: string): Promise<AgentDiagnosticsView | undefined>
  listSessions(query: { readonly topicId?: string; readonly agentId?: string; readonly conversationKey?: string }): Promise<readonly AgentSessionView[]>
  getSessionTranscript?(sessionId: string, limit?: number): Promise<SessionTranscriptView | undefined>
  replySessionInteraction?(
    sessionId: string,
    interactionId: string,
    input: ReplySessionInteractionRequest,
  ): Promise<{ readonly replied: true }>
  clearSessionHistory?(sessionId: string): Promise<AgentSessionView | undefined>
}

export async function handleAgentRoutes(context: RouteContext, handlers: AgentRouteHandlers | undefined): Promise<boolean> {
  const { request, response, url, readJson } = context
  const notConfigured = (): void => {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'agent registry is not configured')))
  }
  const writeError = (error: unknown): void => {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }

  if (request.method === 'GET' && url.pathname === '/v1/agent-registry') {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    jsonWrite(response, 200, resultOk(await handlers.listAgents()))
    return true
  }

  const diagnosticsMatch = /^\/v1\/agents\/([^/]+)\/diagnostics$/.exec(url.pathname)
  if (request.method === 'GET' && diagnosticsMatch !== null) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    try {
      const diagnostics = await handlers.getAgentDiagnostics(decodeURIComponent(diagnosticsMatch[1] ?? ''))
      if (diagnostics === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'agent not found')))
      else jsonWrite(response, 200, resultOk(diagnostics))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const healthMatch = /^\/v1\/agents\/([^/]+)\/health$/.exec(url.pathname)
  if (request.method === 'POST' && healthMatch !== null) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    try {
      const agent = await handlers.refreshAgentHealth(decodeURIComponent(healthMatch[1] ?? ''))
      if (agent === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'agent not found')))
      else jsonWrite(response, 200, resultOk(agent))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const agentMatch = /^\/v1\/agents\/([^/]+)$/.exec(url.pathname)
  if (request.method === 'PATCH' && agentMatch !== null) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    const body = await readJson()
    if (!isUpdateAgentRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid agent update request')))
      return true
    }
    try {
      const agent = await handlers.updateAgent(decodeURIComponent(agentMatch[1] ?? ''), body)
      if (agent === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'agent not found')))
      else jsonWrite(response, 200, resultOk(agent))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  if (request.method === 'GET' && url.pathname === '/v1/sessions') {
    if (handlers === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'session management is not configured')))
      return true
    }
    const topicId = url.searchParams.get('topicId') ?? undefined
    const agentId = url.searchParams.get('agentId') ?? undefined
    const conversationKey = url.searchParams.get('conversationKey') ?? undefined
    jsonWrite(response, 200, resultOk(await handlers.listSessions({
      ...(topicId === undefined ? {} : { topicId }),
      ...(agentId === undefined ? {} : { agentId }),
      ...(conversationKey === undefined ? {} : { conversationKey }),
    })))
    return true
  }

  const transcriptMatch = /^\/v1\/sessions\/([^/]+)\/messages$/.exec(url.pathname)
  if (request.method === 'GET' && transcriptMatch !== null) {
    if (handlers?.getSessionTranscript === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'session transcript is not configured')))
      return true
    }
    try {
      const limitRaw = url.searchParams.get('limit')
      const limit = limitRaw === null ? undefined : Number(limitRaw)
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)) {
        jsonWrite(response, 400, resultErr(sheError('invalid_request', 'limit must be an integer between 1 and 500')))
        return true
      }
      const transcript = await handlers.getSessionTranscript(decodeURIComponent(transcriptMatch[1] ?? ''), limit)
      if (transcript === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'agent session not found')))
      else jsonWrite(response, 200, resultOk(transcript))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const clearMessagesMatch = /^\/v1\/sessions\/([^/]+)\/messages$/.exec(url.pathname)
  if (request.method === 'DELETE' && clearMessagesMatch !== null) {
    if (handlers?.clearSessionHistory === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'session history management is not configured')))
      return true
    }
    try {
      const session = await handlers.clearSessionHistory(decodeURIComponent(clearMessagesMatch[1] ?? ''))
      if (session === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'agent session not found')))
      else jsonWrite(response, 200, resultOk(session))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const interactionReplyMatch = /^\/v1\/sessions\/([^/]+)\/interactions\/([^/]+)\/reply$/.exec(url.pathname)
  if (request.method === 'POST' && interactionReplyMatch !== null) {
    if (handlers?.replySessionInteraction === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'session interaction replies are not configured')))
      return true
    }
    const body = await readJson()
    if (typeof body !== 'object' || body === null || Array.isArray(body)
      || typeof (body as { answer?: unknown }).answer !== 'object'
      || (body as { answer?: unknown }).answer === null
      || Array.isArray((body as { answer?: unknown }).answer)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'answer must be an object')))
      return true
    }
    try {
      const result = await handlers.replySessionInteraction(
        decodeURIComponent(interactionReplyMatch[1] ?? ''),
        decodeURIComponent(interactionReplyMatch[2] ?? ''),
        body as ReplySessionInteractionRequest,
      )
      jsonWrite(response, 200, resultOk(result))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  return false
}
