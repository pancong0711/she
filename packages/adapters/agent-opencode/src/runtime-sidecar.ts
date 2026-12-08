/** OpenCode runtime sidecar: OpenCodeHttpBackend through the shared SHE runtime protocol. */

import { randomUUID } from 'node:crypto'
import { RuntimeSidecarServer } from '@she/agent-runtime/sidecar'
import { OpenCodeHttpBackend, type OpenCodeHttpBackendOptions } from './backend.js'
import { OpenCodeTeamMcpServer } from './team-mcp-server.js'

export interface OpenCodeRuntimeSidecarOptions extends OpenCodeHttpBackendOptions {
  readonly bearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  /** `remote` registers a local HTTP MCP server; `client` keeps the legacy WebSocket bridge. */
  readonly teamMcpMode?: 'remote' | 'client'
}

export class OpenCodeRuntimeSidecar {
  readonly backend: OpenCodeHttpBackend
  private readonly server: RuntimeSidecarServer
  private readonly teamMcpMode: 'remote' | 'client'
  private teamMcpServer: OpenCodeTeamMcpServer | undefined

  constructor(options: OpenCodeRuntimeSidecarOptions) {
    this.backend = new OpenCodeHttpBackend({
      ...options,
      enableTeamTools: options.enableTeamTools !== false,
    })
    this.teamMcpMode = options.teamMcpMode ?? 'remote'
    this.server = new RuntimeSidecarServer({
      backend: this.backend,
      ...(options.bearerToken === undefined ? {} : { bearerToken: options.bearerToken }),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
      ...(options.toolRequestTimeoutMs === undefined ? {} : { toolRequestTimeoutMs: options.toolRequestTimeoutMs }),
    })
  }

  async start(host = '127.0.0.1', port = 0): Promise<{ readonly host: string; readonly port: number; readonly endpoint: string }> {
    if (this.teamMcpMode === 'remote' && this.backend['options'].enableTeamTools !== false) {
      const authToken = randomUUID()
      this.teamMcpServer = new OpenCodeTeamMcpServer({
        callTool: async (toolName, input, sessionID) => await this.backend.callTeamTool(toolName, input, sessionID),
        authToken,
      })
      const mcp = await this.teamMcpServer.start('127.0.0.1', 0)
      this.backend.setTeamMcpServer(mcp.endpoint, authToken)
    }
    return await this.server.start(host, port)
  }

  async close(): Promise<void> {
    await this.server.close()
    await this.teamMcpServer?.close().catch(() => undefined)
    this.teamMcpServer = undefined
    await this.backend.close()
  }
}
