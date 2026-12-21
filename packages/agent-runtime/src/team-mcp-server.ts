/** Shared stateless HTTP MCP endpoint for SHE Flat Team host-mediated tools. */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { isRecord, objectValue, stringValue } from './acp-protocol.js'
import { SHE_TEAM_TOOL_DEFINITIONS, type SheTeamToolDefinition, type SheTeamToolName } from './team-tool-definitions.js'

const MAX_BODY_BYTES = 1024 * 1024
const TOOLS = SHE_TEAM_TOOL_DEFINITIONS
const TOOL_NAMES = new Set<string>(TOOLS.map(tool => tool.name))

export interface TeamMcpAuthContext {
  readonly sessionToken?: string
  readonly request: IncomingMessage
  readonly url: URL
}

export interface TeamMcpAuthentication {
  readonly sessionToken?: string
}

export interface TeamMcpToolContext extends TeamMcpAuthentication {
  readonly request: IncomingMessage
  readonly url: URL
  /** JSON-RPC `params._meta`, when supplied by the agent runtime. */
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface TeamMcpServerOptions {
  readonly callTool: (
    toolName: SheTeamToolName,
    input: Readonly<Record<string, unknown>>,
    context: TeamMcpToolContext,
  ) => Promise<unknown>
  /** Resolve a bearer/query token into the context passed to `callTool`. */
  readonly authenticate?: (context: TeamMcpAuthContext) => TeamMcpAuthentication | undefined
  /**
   * Optional per-authentication Team MCP tool allowlist. Omitted or
   * `undefined` preserves the legacy full tool surface.
   */
  readonly toolNamesFor?: (authentication: TeamMcpAuthentication) => readonly string[] | undefined
  /** Optional fixed bearer token. */
  readonly authToken?: string
  /** Accept `?token=` as a fallback for clients that cannot set headers. */
  readonly allowQueryToken?: boolean
  /** Reject anonymous requests even when no authenticator/token is configured. */
  readonly requireAuthentication?: boolean
  readonly mcpSessionId?: string
  readonly allowDelete?: boolean
  readonly serverName?: string
  readonly maxBodyBytes?: number
}

interface JsonRpcRequest {
  readonly id?: unknown
  readonly method: string
  readonly params?: unknown
}

function writeJson(
  response: ServerResponse,
  status: number,
  payload: unknown,
  mcpSessionId?: string,
): void {
  const text = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(text)),
    ...(mcpSessionId === undefined ? {} : { 'mcp-session-id': mcpSessionId }),
  })
  response.end(text)
}

async function readJson(request: IncomingMessage, maxBodyBytes: number): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.byteLength
    if (size > maxBodyBytes) {
      throw Object.assign(new Error('request body is too large'), { statusCode: 413 })
    }
    chunks.push(buffer)
  }
  if (chunks.length === 0) return undefined
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

function bearerToken(request: IncomingMessage): string | undefined {
  const authorization = request.headers.authorization
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) return undefined
  const token = authorization.slice('Bearer '.length).trim()
  return token === '' ? undefined : token
}

function requestToken(request: IncomingMessage, url: URL, allowQueryToken: boolean): string | undefined {
  const bearer = bearerToken(request)
  if (bearer !== undefined) return bearer
  if (!allowQueryToken) return undefined
  const queryToken = url.searchParams.get('token')?.trim()
  return queryToken === undefined || queryToken === '' ? undefined : queryToken
}

/** Stateless Streamable-HTTP-like MCP endpoint sufficient for ACP/OpenCode clients. */
export class TeamMcpServer {
  private readonly options: TeamMcpServerOptions
  private server: Server | undefined
  private endpoint: string | undefined

  constructor(options: TeamMcpServerOptions) {
    this.options = options
  }

  async start(host = '127.0.0.1', port = 0): Promise<{ readonly endpoint: string }> {
    if (this.server !== undefined) throw new Error('team MCP server is already running')
    const server = createServer((request, response) => {
      void this.handle(request, response).catch(error => {
        if (!response.headersSent) {
          writeJson(response, 500, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
          }, this.options.mcpSessionId)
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
    if (address === null) throw new Error('team MCP server did not bind a TCP port')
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

  private authentication(request: IncomingMessage, url: URL): TeamMcpAuthentication | undefined {
    const token = requestToken(request, url, this.options.allowQueryToken === true)
    const authContext: TeamMcpAuthContext = { ...(token === undefined ? {} : { sessionToken: token }), request, url }
    const fixedToken = this.options.authToken
    if (fixedToken !== undefined && fixedToken !== '') {
      return token === fixedToken ? { sessionToken: token } : undefined
    }
    if (this.options.authenticate !== undefined) {
      return this.options.authenticate(authContext)
    }
    if (this.options.requireAuthentication === true && token === undefined) return undefined
    return token === undefined ? {} : { sessionToken: token }
  }

  private visibleTools(authentication: TeamMcpAuthentication): readonly SheTeamToolDefinition[] {
    const allowed = this.options.toolNamesFor?.(authentication)
    if (allowed === undefined) return TOOLS
    const names = new Set(allowed)
    return TOOLS.filter(tool => names.has(tool.name))
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://she-team-mcp.invalid')
    const authentication = this.authentication(request, url)
    if (authentication === undefined) {
      writeJson(response, 401, { error: 'unauthorized' }, this.options.mcpSessionId)
      return
    }
    if (url.pathname !== '/mcp') {
      writeJson(response, 404, { error: 'not found' }, this.options.mcpSessionId)
      return
    }
    const allowDelete = this.options.allowDelete === true
    const methods = allowDelete ? 'POST, DELETE' : 'POST'
    if (request.method === 'GET') {
      response.writeHead(405, { allow: methods })
      response.end()
      return
    }
    if (request.method === 'DELETE') {
      if (!allowDelete) {
        response.writeHead(405, { allow: methods })
        response.end()
        return
      }
      response.writeHead(204, this.options.mcpSessionId === undefined ? {} : { 'mcp-session-id': this.options.mcpSessionId })
      response.end()
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { allow: methods })
      response.end()
      return
    }

    let body: unknown
    try {
      body = await readJson(request, this.options.maxBodyBytes ?? MAX_BODY_BYTES)
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode ?? 400
      writeJson(response, status, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: error instanceof Error ? error.message : 'invalid JSON' },
      }, this.options.mcpSessionId)
      return
    }
    if (!isRecord(body)) {
      writeJson(response, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'invalid JSON-RPC request' },
      }, this.options.mcpSessionId)
      return
    }
    const rpc: JsonRpcRequest = {
      ...(Object.hasOwn(body, 'id') ? { id: body.id } : {}),
      method: typeof body.method === 'string' ? body.method : '',
      ...(body.params === undefined ? {} : { params: body.params }),
    }
    if (rpc.method === '') {
      writeJson(response, 400, {
        jsonrpc: '2.0',
        id: rpc.id ?? null,
        error: { code: -32600, message: 'method is required' },
      }, this.options.mcpSessionId)
      return
    }
    if (rpc.id === undefined) {
      response.writeHead(202)
      response.end()
      return
    }
    const context: TeamMcpToolContext = {
      ...authentication,
      request,
      url,
    }
    if (rpc.method === 'initialize') {
      const requested = isRecord(rpc.params) && typeof rpc.params.protocolVersion === 'string'
        ? rpc.params.protocolVersion
        : '2025-03-26'
      writeJson(response, 200, {
        jsonrpc: '2.0',
        id: rpc.id,
        result: {
          protocolVersion: requested,
          capabilities: { tools: {} },
          serverInfo: { name: this.options.serverName ?? 'she_team', version: '1.0.0' },
        },
      }, this.options.mcpSessionId)
      return
    }
    if (rpc.method === 'ping') {
      writeJson(response, 200, { jsonrpc: '2.0', id: rpc.id, result: {} }, this.options.mcpSessionId)
      return
    }
    if (rpc.method === 'prompts/list') {
      writeJson(response, 200, { jsonrpc: '2.0', id: rpc.id, result: { prompts: [] } }, this.options.mcpSessionId)
      return
    }
    if (rpc.method === 'resources/list') {
      writeJson(response, 200, { jsonrpc: '2.0', id: rpc.id, result: { resources: [] } }, this.options.mcpSessionId)
      return
    }
    if (rpc.method === 'resources/templates/list') {
      writeJson(response, 200, { jsonrpc: '2.0', id: rpc.id, result: { resourceTemplates: [] } }, this.options.mcpSessionId)
      return
    }
    if (rpc.method === 'tools/list') {
      writeJson(response, 200, {
        jsonrpc: '2.0',
        id: rpc.id,
        result: { tools: this.visibleTools(authentication) },
      }, this.options.mcpSessionId)
      return
    }
    if (rpc.method === 'tools/call') {
      const params = objectValue(rpc.params) ?? {}
      const name = stringValue(params.name)
      if (name === undefined || !TOOL_NAMES.has(name)) {
        writeJson(response, 200, {
          jsonrpc: '2.0',
          id: rpc.id,
          result: { content: [{ type: 'text', text: `Unknown tool: ${String(name)}` }], isError: true },
        }, this.options.mcpSessionId)
        return
      }
      const visible = this.visibleTools(authentication)
      if (!visible.some(tool => tool.name === name)) {
        const available = visible.map(tool => tool.name).join(', ') || '(none)'
        writeJson(response, 200, {
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            content: [{
              type: 'text',
              text: `Team tool ${JSON.stringify(name)} is not available for this session's role. Available Team tools: ${available}.`,
            }],
            isError: true,
          },
        }, this.options.mcpSessionId)
        return
      }
      const input = objectValue(params.arguments) ?? {}
      const metadata = objectValue(params._meta)
      try {
        const result = await this.options.callTool(name as SheTeamToolName, input, {
          ...context,
          ...(metadata === undefined ? {} : { metadata }),
        })
        writeJson(response, 200, {
          jsonrpc: '2.0',
          id: rpc.id,
          result: { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result) }] },
        }, this.options.mcpSessionId)
      } catch (error) {
        writeJson(response, 200, {
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
            isError: true,
          },
        }, this.options.mcpSessionId)
      }
      return
    }
    writeJson(response, 200, {
      jsonrpc: '2.0',
      id: rpc.id,
      error: { code: -32601, message: `Method not found: ${rpc.method}` },
    }, this.options.mcpSessionId)
  }
}
