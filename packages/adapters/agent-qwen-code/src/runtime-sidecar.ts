/** Qwen Code 0.x runtime sidecar: daemon backend through the shared SHE runtime protocol. */

import { randomUUID } from 'node:crypto'
import { RuntimeSidecarServer } from '@she/agent-runtime/sidecar'
import { QwenCode0DaemonBackend, type QwenCode0DaemonBackendOptions } from './backend.js'
import { QwenTeamMcpServer } from './mcp-server.js'

export interface QwenCode0RuntimeSidecarOptions extends QwenCode0DaemonBackendOptions {
  readonly sidecarBearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  readonly enableTeamTools?: boolean
}

export class QwenCode0RuntimeSidecar {
  readonly backend: QwenCode0DaemonBackend
  private readonly server: RuntimeSidecarServer
  private readonly teamToolsEnabled: boolean
  private mcpServer: QwenTeamMcpServer | undefined

  constructor(options: QwenCode0RuntimeSidecarOptions) {
    const backendOptions: QwenCode0DaemonBackendOptions = {
      ...options,
      enableTeamTools: options.enableTeamTools !== false,
    }
    this.teamToolsEnabled = options.enableTeamTools !== false
    this.backend = new QwenCode0DaemonBackend(backendOptions)
    this.server = new RuntimeSidecarServer({
      backend: this.backend,
      ...(options.sidecarBearerToken === undefined ? {} : { bearerToken: options.sidecarBearerToken }),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
      ...(options.toolRequestTimeoutMs === undefined ? {} : { toolRequestTimeoutMs: options.toolRequestTimeoutMs }),
    })
  }

  async start(host = '127.0.0.1', port = 0): Promise<{ readonly host: string; readonly port: number; readonly endpoint: string }> {
    if (this.teamToolsEnabled) {
      const authToken = randomUUID()
      this.mcpServer = new QwenTeamMcpServer({
        callTool: async (toolName, input) => await this.backend.callTeamTool(toolName, input),
        authToken,
      })
      const mcp = await this.mcpServer.start('127.0.0.1', 0)
      this.backend.setTeamMcpServerUrl(mcp.endpoint, authToken)
      await this.backend.configureTeamTools()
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
