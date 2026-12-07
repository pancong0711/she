/** HTTP/NDJSON client for the in-sandbox Qoder bridge. */

import type {
  QoderBridgeConfig,
  QoderBridgeHealth,
  QoderBridgeInteractionReply,
  QoderBridgeMessagesView,
  QoderBridgeModelsView,
  QoderBridgePermissionRequest,
  QoderBridgePromptRequest,
  QoderBridgeSessionCreateRequest,
  QoderBridgeSessionView,
  QoderBridgeStreamEvent,
  QoderBridgeToolReply,
} from './protocol.js'

function trimBaseUrl(value: string): string {
  return value.replace(/\/+$/, '')
}

async function responseJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => undefined) as unknown
  if (!response.ok) {
    const message = typeof body === 'object' && body !== null && 'error' in body
      ? String((body as { error?: { message?: unknown } }).error?.message ?? `Qoder bridge HTTP ${String(response.status)}`)
      : `Qoder bridge HTTP ${String(response.status)}`
    throw new Error(message)
  }
  return body as T
}

function parseLine(line: string): QoderBridgeStreamEvent | undefined {
  const text = line.trim()
  if (text === '') return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return { type: 'bridge-error', message: 'Qoder bridge returned malformed NDJSON' }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { type: 'bridge-error', message: 'Qoder bridge returned a non-object event' }
  }
  const event = parsed as Record<string, unknown>
  if (event.type === 'sdk') return { type: 'sdk', message: event.message }
  if (event.type === 'permission-request' && typeof event.interactionId === 'string' && typeof event.toolName === 'string') {
    return event as unknown as QoderBridgePermissionRequest
  }
  if (event.type === 'tool-request'
    && typeof event.requestId === 'string'
    && typeof event.toolName === 'string'
    && typeof event.input === 'object'
    && event.input !== null
    && !Array.isArray(event.input)) {
    return event as unknown as QoderBridgeStreamEvent
  }
  if (event.type === 'bridge-error' && typeof event.message === 'string') return { type: 'bridge-error', message: event.message }
  if (event.type === 'bridge-end') return { type: 'bridge-end' }
  return undefined
}

export class QoderBridgeClient {
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch

  constructor(config: QoderBridgeConfig) {
    this.baseUrl = trimBaseUrl(config.baseUrl)
    this.fetchImpl = config.fetchImpl ?? fetch
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    if (!headers.has('accept')) headers.set('accept', 'application/json')
    if (init.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json')
    return await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      redirect: 'error',
      headers,
    })
  }

  async health(signal?: AbortSignal): Promise<QoderBridgeHealth> {
    const response = await this.request('/health', { method: 'GET', ...(signal === undefined ? {} : { signal }) })
    return await responseJson<QoderBridgeHealth>(response)
  }

  async createSession(input: QoderBridgeSessionCreateRequest, signal?: AbortSignal): Promise<QoderBridgeSessionView> {
    const response = await this.request('/v1/sessions', {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal === undefined ? {} : { signal }),
    })
    return await responseJson<QoderBridgeSessionView>(response)
  }

  async listSessions(signal?: AbortSignal): Promise<readonly QoderBridgeSessionView[]> {
    const response = await this.request('/v1/sessions', { method: 'GET', ...(signal === undefined ? {} : { signal }) })
    return await responseJson<readonly QoderBridgeSessionView[]>(response)
  }

  async listModels(signal?: AbortSignal): Promise<QoderBridgeModelsView> {
    const response = await this.request('/v1/models', { method: 'GET', ...(signal === undefined ? {} : { signal }) })
    return await responseJson<QoderBridgeModelsView>(response)
  }

  async getMessages(sessionId: string, after = 0, signal?: AbortSignal): Promise<QoderBridgeMessagesView> {
    const query = after > 0 ? `?after=${String(after)}` : ''
    const response = await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/messages${query}`, {
      method: 'GET',
      ...(signal === undefined ? {} : { signal }),
    })
    return await responseJson<QoderBridgeMessagesView>(response)
  }

  async replyInteraction(sessionId: string, interactionId: string, input: QoderBridgeInteractionReply, signal?: AbortSignal): Promise<void> {
    const response = await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(interactionId)}`, {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal === undefined ? {} : { signal }),
    })
    if (!response.ok) await responseJson<unknown>(response)
  }

  async replyToolRequest(sessionId: string, requestId: string, input: QoderBridgeToolReply, signal?: AbortSignal): Promise<void> {
    const response = await this.request(
      `/v1/sessions/${encodeURIComponent(sessionId)}/tool-requests/${encodeURIComponent(requestId)}`,
      {
        method: 'POST',
        body: JSON.stringify(input),
        ...(signal === undefined ? {} : { signal }),
      },
    )
    if (!response.ok) await responseJson<unknown>(response)
  }

  async getSession(sessionId: string, signal?: AbortSignal): Promise<QoderBridgeSessionView> {
    const response = await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'GET',
      ...(signal === undefined ? {} : { signal }),
    })
    return await responseJson<QoderBridgeSessionView>(response)
  }

  async cancel(sessionId: string, signal?: AbortSignal): Promise<void> {
    const response = await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/cancel`, {
      method: 'POST',
      body: '{}',
      ...(signal === undefined ? {} : { signal }),
    })
    if (!response.ok) await responseJson<unknown>(response)
  }

  async dispose(sessionId: string, options: { readonly deleteTranscript?: boolean } = {}, signal?: AbortSignal): Promise<void> {
    const query = options.deleteTranscript === true ? '?deleteTranscript=true' : ''
    const response = await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}${query}`, {
      method: 'DELETE',
      ...(signal === undefined ? {} : { signal }),
    })
    if (!response.ok) await responseJson<unknown>(response)
  }

  async *prompt(sessionId: string, input: QoderBridgePromptRequest, signal?: AbortSignal): AsyncIterable<QoderBridgeStreamEvent> {
    const response = await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/prompt`, {
      method: 'POST',
      body: JSON.stringify(input),
      headers: { accept: 'application/x-ndjson' },
      ...(signal === undefined ? {} : { signal }),
    })
    if (!response.ok) {
      await responseJson<unknown>(response)
      return
    }
    if (response.body === null) {
      yield { type: 'bridge-error', message: 'Qoder bridge returned no response body' }
      yield { type: 'bridge-end' }
      return
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (true) {
        const { value, done } = await reader.read()
        buffer += decoder.decode(value, { stream: !done })
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const line = buffer.slice(0, newline)
          buffer = buffer.slice(newline + 1)
          const event = parseLine(line)
          if (event !== undefined) yield event
          newline = buffer.indexOf('\n')
        }
        if (done) break
      }
      const tail = parseLine(buffer)
      if (tail !== undefined) yield tail
    } finally {
      reader.releaseLock()
    }
  }
}
