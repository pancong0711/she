/** Local HTTP MCP server used by dsh ACP sessions for SHE Flat Team tools. */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { SHE_TEAM_TOOL_DEFINITIONS, type SheTeamToolName } from '@she/agent-runtime'

export type DshTeamToolName = SheTeamToolName

export interface DshTeamMcpServerOptions {
  /** Validate the per-session bearer token before dispatching any tool call. */
  readonly authenticate: (sessionToken: string) => boolean
  /** Route a tool call to the active prompt bound to this session token. */
  readonly callTool: (
    sessionToken: string,
    toolName: DshTeamToolName,
    input: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>
}

const TOOLS = SHE_TEAM_TOOL_DEFINITIONS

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

function writeJson(response: ServerResponse, status: number, payload: unknown): void {
  const text = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(text)),
    'mcp-session-id': 'she-team-local',
  })
  response.end(text)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Stateless Streamable-HTTP-like MCP endpoint for ACP MCP client compatibility. */
export class DshTeamMcpServer {
  private readonly options: DshTeamMcpServerOptions
  private server: Server | undefined
  private endpoint: string | undefined

  constructor(options: DshTeamMcpServerOptions) {
    this.options = options
  }

  async start(host = '127.0.0.1', port = 0): Promise<{ readonly endpoint: string }> {
    if (this.server !== undefined) throw new Error('dsh team MCP server is already running')
    const server = createServer((request, response) => {
      void this.handle(request, response).catch(error => {
        if (!response.headersSent) {
          writeJson(response, 500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } })
        } else {
          response.destroy()
        }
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
    if (address === null) throw new Error('dsh team MCP server did not bind a TCP port')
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

  private sessionToken(request: IncomingMessage): string | undefined {
    const authorization = request.headers.authorization
    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) return undefined
    const token = authorization.slice('Bearer '.length).trim()
    return token === '' || !this.options.authenticate(token) ? undefined : token
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const sessionToken = this.sessionToken(request)
    if (sessionToken === undefined) {
      writeJson(response, 401, { error: 'unauthorized' })
      return
    }
    const url = new URL(request.url ?? '/', 'http://dsh-team-mcp.invalid')
    if (url.pathname !== '/mcp') {
      writeJson(response, 404, { error: 'not found' })
      return
    }
    if (request.method === 'GET') {
      // These tools do not require a server-initiated notification stream.
      response.writeHead(405, { allow: 'POST, DELETE' })
      response.end()
      return
    }
    if (request.method === 'DELETE') {
      response.writeHead(204, { 'mcp-session-id': 'she-team-local' })
      response.end()
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { allow: 'POST, DELETE' })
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
      })
      return
    }
    if (method === 'ping') {
      writeJson(response, 200, { jsonrpc: '2.0', id, result: {} })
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
      writeJson(response, 200, { jsonrpc: '2.0', id, result: { tools: TOOLS } })
      return
    }
    if (method === 'tools/call') {
      const params = isRecord(body.params) ? body.params : {}
      const name = typeof params.name === 'string' ? params.name as DshTeamToolName : undefined
      if (name === undefined || !TOOLS.some(tool => tool.name === name)) {
        writeJson(response, 200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Unknown tool: ${String(name)}` }], isError: true } })
        return
      }
      const input = isRecord(params.arguments) ? params.arguments : {}
      try {
        const result = await this.options.callTool(sessionToken, name, input)
        writeJson(response, 200, {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }] },
        })
      } catch (error) {
        writeJson(response, 200, {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true },
        })
      }
      return
    }
    writeJson(response, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
  }
}
