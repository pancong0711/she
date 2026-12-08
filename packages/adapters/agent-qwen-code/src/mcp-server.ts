/** Local HTTP MCP server used by the Qwen Code 0 daemon for Flat Team tools. */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export type QwenTeamToolName =
  | 'team_context'
  | 'team_list_members'
  | 'team_send_message'
  | 'team_list_messages'
  | 'team_ack_messages'
  | 'team_delegate_task'
  | 'team_get_task'
  | 'team_read_result'
  | 'team_cancel_child_task'

export interface QwenTeamMcpServerOptions {
  readonly callTool: (toolName: QwenTeamToolName, input: Readonly<Record<string, unknown>>) => Promise<unknown>
  /** Optional bearer token required on every MCP request. */
  readonly authToken?: string
}

interface ToolDefinition {
  readonly name: QwenTeamToolName
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}

const TOOLS: readonly ToolDefinition[] = [
  {
    name: 'team_context',
    description: 'Return the current agent Flat Team memberships and active topic lead state.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'team_list_members',
    description: 'List Flat Team members and their execute/delegate capabilities.',
    inputSchema: { type: 'object', properties: { teamId: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'team_send_message',
    description: 'Send a durable coordination message to another member of the current Flat Team.',
    inputSchema: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        recipientAgentId: { type: 'string' },
        text: { type: 'string' },
        idempotencyKey: { type: 'string', maxLength: 200 },
      },
      required: ['recipientAgentId', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_list_messages',
    description: 'List Flat Team messages visible to this agent.',
    inputSchema: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        direction: { type: 'string', enum: ['inbox', 'outbox', 'all'] },
        unreadOnly: { type: 'boolean' },
        limit: { type: 'number', minimum: 1, maximum: 50 },
        cursor: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'team_ack_messages',
    description: 'Mark processed inbox messages as read for this agent.',
    inputSchema: {
      type: 'object',
      properties: {
        teamId: { type: 'string' },
        messageIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50 },
      },
      required: ['messageIds'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_delegate_task',
    description: 'Delegate a child task to another executable member of the current Flat Team.',
    inputSchema: {
      type: 'object',
      properties: { teamId: { type: 'string' }, workerAgentId: { type: 'string' }, request: { type: 'string' }, title: { type: 'string' } },
      required: ['workerAgentId', 'request'],
      additionalProperties: false,
    },
  },
  {
    name: 'team_get_task',
    description: 'Read a Flat Team task visible to this agent.',
    inputSchema: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'], additionalProperties: false },
  },
  {
    name: 'team_read_result',
    description: 'Read a delegated task status, artifacts and timeline.',
    inputSchema: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'], additionalProperties: false },
  },
  {
    name: 'team_cancel_child_task',
    description: 'Cancel a child task delegated by the current topic lead.',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string' }, reason: { type: 'string' } },
      required: ['taskId'],
      additionalProperties: false,
    },
  },
]

const MAX_BODY_BYTES = 1024 * 1024

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.byteLength
    if (size > MAX_BODY_BYTES) throw new Error('request body is too large')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return undefined
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

function writeJson(response: ServerResponse, status: number, payload: unknown, sessionId?: string): void {
  const text = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(text)),
    ...(sessionId === undefined ? {} : { 'mcp-session-id': sessionId }),
  })
  response.end(text)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Stateless Streamable-HTTP-like MCP endpoint sufficient for Qwen's MCP client. */
export class QwenTeamMcpServer {
  private readonly options: QwenTeamMcpServerOptions
  private server: Server | undefined
  private endpoint: string | undefined

  constructor(options: QwenTeamMcpServerOptions) {
    this.options = options
  }

  async start(host = '127.0.0.1', port = 0): Promise<{ readonly endpoint: string }> {
    if (this.server !== undefined) throw new Error('Qwen team MCP server is already running')
    const server = createServer((request, response) => {
      void this.handle(request, response).catch(error => {
        if (!response.headersSent) writeJson(response, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } })
        else response.destroy()
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.server = server
    const address = server.address() as AddressInfo | null
    if (address === null) throw new Error('Qwen team MCP server did not bind a TCP port')
    this.endpoint = `http://${address.address}:${String(address.port)}/mcp`
    return { endpoint: this.endpoint }
  }

  async close(): Promise<void> {
    const server = this.server
    this.server = undefined
    if (server === undefined) return
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => {
      server.close(error => error === undefined ? resolve() : reject(error))
    })
  }

  private authorized(request: IncomingMessage, url: URL): boolean {
    const token = this.options.authToken
    if (token === undefined || token === '') return true
    return request.headers.authorization === `Bearer ${token}`
      || url.searchParams.get('token') === token
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://qwen-team-mcp.invalid')
    if (!this.authorized(request, url)) {
      writeJson(response, 401, { error: 'unauthorized' })
      return
    }
    if (url.pathname !== '/mcp') {
      writeJson(response, 404, { error: 'not found' })
      return
    }
    if (request.method === 'GET') {
      // No server-initiated notification stream is required for these tools.
      response.writeHead(405, { allow: 'POST' })
      response.end()
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { allow: 'POST' })
      response.end()
      return
    }
    const body = await readJson(request)
    if (!isRecord(body)) {
      writeJson(response, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'invalid JSON-RPC request' } })
      return
    }
    const id = body.id
    const method = typeof body.method === 'string' ? body.method : undefined
    if (method === undefined) {
      writeJson(response, 400, { jsonrpc: '2.0', id: id ?? null, error: { code: -32600, message: 'method is required' } })
      return
    }
    if (id === undefined) {
      // notifications/initialized and any other notification.
      response.writeHead(202)
      response.end()
      return
    }
    if (method === 'initialize') {
      const requested = isRecord(body.params) && typeof body.params.protocolVersion === 'string'
        ? body.params.protocolVersion
        : '2025-03-26'
      writeJson(response, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requested,
          capabilities: { tools: {} },
          serverInfo: { name: 'she_team', version: '1.0.0' },
        },
      }, 'she-team-local')
      return
    }
    if (method === 'ping') {
      writeJson(response, 200, { jsonrpc: '2.0', id, result: {} }, 'she-team-local')
      return
    }
    if (method === 'prompts/list') {
      writeJson(response, 200, { jsonrpc: '2.0', id, result: { prompts: [] } })
      return
    }
    if (method === 'resources/list') {
      writeJson(response, 200, { jsonrpc: '2.0', id, result: { resources: [] } })
      return
    }
    if (method === 'resources/templates/list') {
      writeJson(response, 200, { jsonrpc: '2.0', id, result: { resourceTemplates: [] } })
      return
    }
    if (method === 'tools/list') {
      writeJson(response, 200, { jsonrpc: '2.0', id, result: { tools: TOOLS } }, 'she-team-local')
      return
    }
    if (method === 'tools/call') {
      const params = isRecord(body.params) ? body.params : {}
      const name = typeof params.name === 'string' ? params.name as QwenTeamToolName : undefined
      if (name === undefined || !TOOLS.some(tool => tool.name === name)) {
        writeJson(response, 200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Unknown tool: ${String(name)}` }], isError: true } }, 'she-team-local')
        return
      }
      const input = isRecord(params.arguments) ? params.arguments : {}
      try {
        const result = await this.options.callTool(name, input)
        writeJson(response, 200, {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }] },
        }, 'she-team-local')
      } catch (error) {
        writeJson(response, 200, {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true },
        }, 'she-team-local')
      }
      return
    }
    writeJson(response, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }, 'she-team-local')
  }
}
