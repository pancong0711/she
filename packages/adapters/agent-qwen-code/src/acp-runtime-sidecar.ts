/** Qwen Code 0.x ACP runtime sidecar with session-scoped Team MCP routing. */

import { RuntimeSidecarServer } from '@she/agent-runtime/sidecar'
import { QwenCode0AcpBackend, type QwenCode0AcpBackendOptions } from './acp-backend.js'
import { QwenTeamMcpServer } from './mcp-server.js'

export interface QwenCode0AcpRuntimeSidecarOptions extends QwenCode0AcpBackendOptions {
  readonly sidecarBearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  readonly enableTeamTools?: boolean
}

export class QwenCode0AcpRuntimeSidecar {
  readonly backend: QwenCode0AcpBackend
  private readonly server: RuntimeSidecarServer
  private readonly teamToolsEnabled: boolean
  private mcpServer: QwenTeamMcpServer | undefined

  constructor(options: QwenCode0AcpRuntimeSidecarOptions) {
    const backendOptions: QwenCode0AcpBackendOptions = {
      ...options,
      enableTeamTools: options.enableTeamTools !== false,
    }
    this.teamToolsEnabled = options.enableTeamTools !== false
    this.backend = new QwenCode0AcpBackend(backendOptions)
    this.server = new RuntimeSidecarServer({
      backend: this.backend,
      ...(options.sidecarBearerToken === undefined ? {} : { bearerToken: options.sidecarBearerToken }),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
      ...(options.toolRequestTimeoutMs === undefined ? {} : { toolRequestTimeoutMs: options.toolRequestTimeoutMs }),
    })
  }

  async start(host = '127.0.0.1', port = 0): Promise<{ readonly host: string; readonly port: number; readonly endpoint: string }> {
    if (this.teamToolsEnabled) {
      this.mcpServer = new QwenTeamMcpServer({
        authenticate: token => this.backend.hasTeamToolToken(token),
        callTool: async (toolName, input, sessionToken) => {
          if (sessionToken === undefined) throw new Error('Qwen team MCP request has no session token')
          return await this.backend.callTeamTool(sessionToken, toolName, input)
        },
      })
      const mcp = await this.mcpServer.start('127.0.0.1', 0)
      this.backend.setTeamMcpServerUrl(mcp.endpoint)
    }
    return await this.server.start(host, port)
  }

  async close(): Promise<void> {
    await this.server.close()
    await this.mcpServer?.close().catch(() => undefined)
    this.mcpServer = undefined
    await this.backend.close()
  }
}
