/** Host adapter: Codex OpenAI Responses client -> Chat Completions upstream. */

import type { ModelProxyProtocolAdapter } from '../types.js'
import {
  mapOpenAiResponsesPathToChat,
  translateOpenAiResponsesRequestToChat,
} from './request.js'
import { createChatToResponsesResponseTransform } from './response.js'

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const OPENAI_RESPONSES_TO_CHAT_ADAPTER: ModelProxyProtocolAdapter = {
  clientProtocol: 'openai-responses',
  upstreamProtocol: 'openai-chat',
  matchesRequest(context) {
    return (context.method === undefined || context.method === 'POST')
      && context.pathname.endsWith('/responses')
  },
  prepareRequest(body, context) {
    if (body.byteLength === 0) return undefined
    let parsed: unknown
    try {
      parsed = JSON.parse(body.toString('utf8'))
    } catch {
      return undefined
    }
    if (!isJsonObject(parsed)) return undefined
    const translated = translateOpenAiResponsesRequestToChat(parsed)
    const fallbackModel = typeof translated.body.model === 'string' ? translated.body.model : undefined
    return {
      pathname: mapOpenAiResponsesPathToChat(context.pathname),
      body: Buffer.from(JSON.stringify(translated.body), 'utf8'),
      responseContentType: () => translated.stream
        ? 'text/event-stream; charset=utf-8'
        : 'application/json; charset=utf-8',
      createResponseTransform: responseContext => createChatToResponsesResponseTransform({
        requestStream: translated.stream,
        upstreamIsSse: responseContext.upstreamIsSse,
        toolNames: translated.toolNames,
        ...(fallbackModel === undefined ? {} : { fallbackModel }),
      }),
    }
  },
}
