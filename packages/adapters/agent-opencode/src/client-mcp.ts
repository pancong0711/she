/** Minimal client-side MCP WebSocket bridge for OpenCode's experimental endpoint. */

export interface OpenCodeClientMcpTool {
  readonly name: string
  readonly description?: string
  readonly inputSchema?: Readonly<Record<string, unknown>>
  readonly handler: (
    args: Readonly<Record<string, unknown>>,
    context: { readonly sessionID?: string },
  ) => Promise<OpenCodeClientMcpToolResult>
}

export type OpenCodeClientMcpToolResult =
  | {
      readonly content: readonly (
        | { readonly type: 'text'; readonly text: string }
        | { readonly type: 'image'; readonly data: string; readonly mimeType: string }
      )[]
      readonly isError?: boolean
    }

export interface OpenCodeClientMcpOptions {
  readonly url: string
  readonly name: string
  readonly directory?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly tools: readonly OpenCodeClientMcpTool[]
  /** Injectable WebSocket implementation for tests. */
  readonly WebSocketImpl?: OpenCodeWebSocketConstructor
  /** Injectable HTTP implementation used to obtain the client-MCP ticket. */
  readonly fetchImpl?: typeof fetch
  readonly onError?: (error: unknown) => void
}

export interface OpenCodeClientMcpConnection {
  /** Resolves once OpenCode has completed the MCP initialize handshake. */
  readonly ready?: Promise<void>
  close(): Promise<void>
}

interface OpenCodeWebSocket {
  readonly readyState: number
  send(data: string): void
  close(code?: number): void
  addEventListener(type: 'message', listener: (event: { readonly data?: unknown }) => void): void
  addEventListener(type: 'close', listener: () => void): void
}

export interface OpenCodeWebSocketConstructor {
  new(url: string, init?: unknown): OpenCodeWebSocket
}

interface JsonRpcMessage {
  readonly id?: unknown
  readonly method?: unknown
  readonly params?: {
    readonly protocolVersion?: unknown
    readonly name?: unknown
    readonly arguments?: Readonly<Record<string, unknown>>
    readonly _meta?: Readonly<Record<string, unknown>>
  }
}

const SESSION_ID_META_KEY = 'ai.opencode/sessionID'
const PROTOCOL_VERSION = '2025-11-25'
const RECONNECT_MIN_MS = 500
const RECONNECT_MAX_MS = 10_000

function clientMcpUrl(options: OpenCodeClientMcpOptions, path: string): URL {
  const base = new URL(options.url)
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  const url = new URL(path, base)
  url.search = base.search
  if (options.directory !== undefined) url.searchParams.set('location[directory]', options.directory)
  url.searchParams.set('name', options.name)
  return url
}

function endpoint(options: OpenCodeClientMcpOptions, ticket: string): string {
  const url = clientMcpUrl(options, 'api/experimental/client-mcp')
  url.searchParams.set('ticket', ticket)
  url.protocol = url.protocol === 'https:' || url.protocol === 'wss:' ? 'wss:' : 'ws:'
  return url.toString()
}

async function requestTicket(options: OpenCodeClientMcpOptions): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch
  const url = clientMcpUrl(options, 'api/experimental/client-mcp/token')
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      ...(options.headers ?? {}),
      'x-opencode-ticket': '1',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  })
  const body = await response.json().catch(() => undefined) as { readonly data?: { readonly ticket?: unknown } } | undefined
  const ticket = body?.data?.ticket
  if (!response.ok || typeof ticket !== 'string' || ticket === '') {
    throw new Error(`OpenCode client-MCP ticket request failed: HTTP ${String(response.status)}`)
  }
  return ticket
}

function parseMessage(text: string): JsonRpcMessage | undefined {
  try {
    const parsed = JSON.parse(text) as unknown
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as JsonRpcMessage : undefined
  } catch {
    return undefined
  }
}

function resultContent(value: unknown): OpenCodeClientMcpToolResult {
  return {
    content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
  }
}

async function respond(options: OpenCodeClientMcpOptions, message: JsonRpcMessage): Promise<Record<string, unknown>> {
  switch (message.method) {
    case 'initialize':
      return {
        result: {
          protocolVersion: typeof message.params?.protocolVersion === 'string' ? message.params.protocolVersion : PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: options.name, version: '1.0.0' },
        },
      }
    case 'ping':
      return { result: {} }
    case 'tools/list':
      return {
        result: {
          tools: options.tools.map(tool => ({
            name: tool.name,
            ...(tool.description === undefined ? {} : { description: tool.description }),
            inputSchema: { type: 'object', ...(tool.inputSchema ?? {}) },
          })),
        },
      }
    case 'tools/call': {
      const toolName = typeof message.params?.name === 'string' ? message.params.name : undefined
      const tool = toolName === undefined ? undefined : options.tools.find(item => item.name === toolName)
      if (tool === undefined) return { error: { code: -32602, message: `Unknown tool: ${String(toolName)}` } }
      const sessionID = message.params?._meta?.[SESSION_ID_META_KEY]
      try {
        const result = await tool.handler(message.params?.arguments ?? {}, {
          ...(typeof sessionID === 'string' ? { sessionID } : {}),
        })
        return { result }
      } catch (error) {
        return {
          result: {
            content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
            isError: true,
          },
        }
      }
    }
    default:
      return { error: { code: -32601, message: `Method not found: ${String(message.method)}` } }
  }
}

/** Connect to OpenCode as an MCP client. Reconnects until close() is called. */
export function connectOpenCodeClientMcp(options: OpenCodeClientMcpOptions): OpenCodeClientMcpConnection {
  const WebSocketImpl = options.WebSocketImpl
    ?? (globalThis as typeof globalThis & { WebSocket?: OpenCodeWebSocketConstructor }).WebSocket
  if (WebSocketImpl === undefined) throw new Error('WebSocket is not available in this runtime')
  let disposed = false
  let reconnectDelay = RECONNECT_MIN_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  let socket: OpenCodeWebSocket | undefined
  let markReady!: () => void
  const ready = new Promise<void>(resolvePromise => { markReady = resolvePromise })
  const scheduleReconnect = (): void => {
    if (disposed) return
    timer = setTimeout(connect, reconnectDelay)
    reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS)
  }
  const connect = (): void => {
    if (disposed) return
    void (async () => {
      let ticket: string
      try {
        ticket = await requestTicket(options)
      } catch (error) {
        options.onError?.(error)
        scheduleReconnect()
        return
      }
      if (disposed) return
      try {
        socket = new WebSocketImpl(endpoint(options, ticket), options.headers === undefined ? undefined : { headers: options.headers })
      } catch (error) {
        options.onError?.(error)
        scheduleReconnect()
        return
      }
      socket.addEventListener('message', event => {
        if (disposed || typeof event.data !== 'string') return
        const message = parseMessage(event.data)
        if (message === undefined) return
        if (message.method === 'notifications/initialized') reconnectDelay = RECONNECT_MIN_MS
        if ((typeof message.id !== 'string' && typeof message.id !== 'number') || typeof message.method !== 'string') return
        void respond(options, message).then(reply => {
          if (socket !== undefined && socket.readyState === 1) socket.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...reply }))
          if (message.method === 'initialize') markReady()
        }).catch(error => options.onError?.(error))
      })
      socket.addEventListener('close', () => {
        socket = undefined
        scheduleReconnect()
      })
    })()
  }
  connect()
  return {
    ready,
    async close() {
      disposed = true
      if (timer !== undefined) clearTimeout(timer)
      socket?.close(1000)
      socket = undefined
    },
  }
}

export function textToolResult(value: unknown, isError = false): OpenCodeClientMcpToolResult {
  const result = resultContent(value)
  return isError ? { ...result, isError: true } : result
}
