/** dsh ACP runtime sidecar through the shared SHE runtime WebService protocol. */

import { randomUUID } from 'node:crypto'
import { RuntimeSidecarServer } from '@she/agent-runtime/sidecar'
import { DshAcpBackend, type DshAcpBackendOptions } from './backend.js'
import { DshTeamMcpServer } from './mcp-server.js'

export interface DshRuntimeSidecarOptions extends DshAcpBackendOptions {
  readonly sidecarBearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  readonly enableTeamTools?: boolean
}

export class DshRuntimeSidecar {
  readonly backend: DshAcpBackend
  private readonly server: RuntimeSidecarServer
  private readonly teamToolsEnabled: boolean
  private mcpServer: DshTeamMcpServer | undefined

  constructor(options: DshRuntimeSidecarOptions) {
    const backendOptions: DshAcpBackendOptions = {
      ...options,
      enableTeamTools: options.enableTeamTools !== false,
    }
    this.teamToolsEnabled = options.enableTeamTools !== false
    this.backend = new DshAcpBackend(backendOptions)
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
      this.mcpServer = new DshTeamMcpServer({
        callTool: async (toolName, input) => await this.backend.callTeamTool(toolName, input),
        authToken,
      })
      const mcp = await this.mcpServer.start('127.0.0.1', 0)
      this.backend.setTeamMcpServerUrl(mcp.endpoint, authToken)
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
