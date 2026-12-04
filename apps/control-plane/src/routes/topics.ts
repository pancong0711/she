/** Topic, binding and session management HTTP routes. */

import type {
  AgentSessionView,
  AgentModelRef,
  ConversationBindingView,
  CreateAgentSessionRequest,
  CreateConversationBindingRequest,
  ClearTopicHistoryResultView,
  CreateTopicRequest,
  TopicDetailView,
  TopicSummaryView,
  UpdateTopicRequest,
} from '@she/protocol'
import { sheError } from '@she/protocol'
import { domainErrorToHttp } from '../http/errors.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import {
  isCreateBindingRequest,
  isCreateSessionRequest,
  isCreateTopicRequest,
  isUpdateTopicRequest,
} from '../http/validation.js'
import type { RouteContext } from './types.js'

export interface TopicRouteHandlers {
  listTopics(): Promise<readonly TopicSummaryView[]>
  getTopic(topicId: string): Promise<TopicDetailView | undefined>
  listBindings(topicId: string): Promise<readonly ConversationBindingView[]>
  listSessions(topicId: string): Promise<readonly AgentSessionView[]>
  createTopic(input: CreateTopicRequest): Promise<TopicDetailView>
  updateTopic(topicId: string, input: UpdateTopicRequest): Promise<TopicDetailView>
  archiveTopic(topicId: string): Promise<TopicDetailView>
  createBinding(topicId: string, input: CreateConversationBindingRequest): Promise<ConversationBindingView>
  unbind(bindingId: string): Promise<ConversationBindingView>
  createSession(topicId: string, input: CreateAgentSessionRequest): Promise<AgentSessionView>
  resumeSession(sessionId: string): Promise<AgentSessionView>
  closeSession(sessionId: string): Promise<AgentSessionView>
  selectSessionModel?(sessionId: string, model: AgentModelRef): Promise<AgentSessionView>
  clearTopicHistory?(topicId: string): Promise<ClearTopicHistoryResultView | undefined>
}

export async function handleTopicRoutes(context: RouteContext, handlers: TopicRouteHandlers | undefined): Promise<boolean> {
  const { request, response, url, readJson } = context
  const notConfigured = (): void => {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'topic management is not configured')))
  }
  const writeError = (error: unknown): void => {
    const mapped = domainErrorToHttp(error)
    jsonWrite(response, mapped.status, resultErr(mapped.error))
  }

  if (url.pathname === '/v1/topics' && (request.method === 'GET' || request.method === 'POST')) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    if (request.method === 'GET') {
      jsonWrite(response, 200, resultOk(await handlers.listTopics()))
      return true
    }
    const body = await readJson()
    if (!isCreateTopicRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid create topic request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.createTopic(body)))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const topicMatch = /^\/v1\/topics\/([^/]+)$/.exec(url.pathname)
  if (topicMatch !== null && (request.method === 'GET' || request.method === 'PATCH')) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    const topicId = decodeURIComponent(topicMatch[1] ?? '')
    if (request.method === 'GET') {
      const topic = await handlers.getTopic(topicId)
      if (topic === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'topic not found')))
      else jsonWrite(response, 200, resultOk(topic))
      return true
    }
    const body = await readJson()
    if (!isUpdateTopicRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid update topic request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.updateTopic(topicId, body)))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const archiveMatch = /^\/v1\/topics\/([^/]+)\/archive$/.exec(url.pathname)
  if (request.method === 'POST' && archiveMatch !== null) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.archiveTopic(decodeURIComponent(archiveMatch[1] ?? ''))))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const topicHistoryMatch = /^\/v1\/topics\/([^/]+)\/messages$/.exec(url.pathname)
  if (request.method === 'DELETE' && topicHistoryMatch !== null) {
    if (handlers?.clearTopicHistory === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'topic history management is not configured')))
      return true
    }
    try {
      const result = await handlers.clearTopicHistory(decodeURIComponent(topicHistoryMatch[1] ?? ''))
      if (result === undefined) jsonWrite(response, 404, resultErr(sheError('not_found', 'topic not found')))
      else jsonWrite(response, 200, resultOk(result))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const sessionsMatch = /^\/v1\/topics\/([^/]+)\/sessions$/.exec(url.pathname)
  if (sessionsMatch !== null && (request.method === 'GET' || request.method === 'POST')) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    const topicId = decodeURIComponent(sessionsMatch[1] ?? '')
    if (request.method === 'GET') {
      jsonWrite(response, 200, resultOk(await handlers.listSessions(topicId)))
      return true
    }
    const body = await readJson()
    if (!isCreateSessionRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid create agent session request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.createSession(topicId, body)))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const bindingsMatch = /^\/v1\/topics\/([^/]+)\/bindings$/.exec(url.pathname)
  if (bindingsMatch !== null && (request.method === 'GET' || request.method === 'POST')) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    const topicId = decodeURIComponent(bindingsMatch[1] ?? '')
    if (request.method === 'GET') {
      jsonWrite(response, 200, resultOk(await handlers.listBindings(topicId)))
      return true
    }
    const body = await readJson()
    if (!isCreateBindingRequest(body)) {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'invalid create conversation binding request')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.createBinding(topicId, body)))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const bindingMatch = /^\/v1\/bindings\/([^/]+)$/.exec(url.pathname)
  if (request.method === 'DELETE' && bindingMatch !== null) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.unbind(decodeURIComponent(bindingMatch[1] ?? ''))))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const sessionModelMatch = /^\/v1\/sessions\/([^/]+)\/model$/.exec(url.pathname)
  if (request.method === 'PATCH' && sessionModelMatch !== null) {
    if (handlers?.selectSessionModel === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'session model selection is not configured')))
      return true
    }
    const body = await readJson() as { readonly model?: AgentModelRef }
    const model = body?.model
    if (model === undefined || typeof model.providerId !== 'string' || typeof model.modelId !== 'string') {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'model.providerId and model.modelId are required')))
      return true
    }
    try {
      jsonWrite(response, 200, resultOk(await handlers.selectSessionModel(decodeURIComponent(sessionModelMatch[1] ?? ''), model)))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  const sessionActionMatch = /^\/v1\/sessions\/([^/]+)\/(resume|close)$/.exec(url.pathname)
  if (request.method === 'POST' && sessionActionMatch !== null) {
    if (handlers === undefined) {
      notConfigured()
      return true
    }
    try {
      const sessionId = decodeURIComponent(sessionActionMatch[1] ?? '')
      const value = sessionActionMatch[2] === 'resume'
        ? await handlers.resumeSession(sessionId)
        : await handlers.closeSession(sessionId)
      jsonWrite(response, 200, resultOk(value))
    } catch (error) {
      writeError(error)
    }
    return true
  }

  return false
}
