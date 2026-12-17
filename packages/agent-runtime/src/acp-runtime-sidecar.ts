/** Shared SHE runtime sidecar host for ACP harness backends. */

import { RuntimeSidecarServer } from './sidecar.js'
import type { SessionTeamToolBackend } from './acp-session-backend.js'
import { SessionTeamMcpHost } from './session-team-mcp-host.js'

export interface AcpRuntimeSidecarOptions<TBackend extends SessionTeamToolBackend> {
  readonly backend: TBackend
  readonly sidecarBearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  readonly enableTeamTools?: boolean
  readonly teamMcpLabel?: string
}

/**
 * Composes RuntimeSidecarServer with the optional loopback Team MCP host.
 * Harness-specific sidecars should be thin wrappers around this class.
 */
export class AcpRuntimeSidecar<TBackend extends SessionTeamToolBackend> {
  readonly backend: TBackend
  private readonly server: RuntimeSidecarServer
  private readonly teamToolsEnabled: boolean
  private readonly teamMcpLabel: string
  private mcpHost: SessionTeamMcpHost | undefined

  constructor(options: AcpRuntimeSidecarOptions<TBackend>) {
    this.backend = options.backend
    this.teamToolsEnabled = options.enableTeamTools !== false
    this.teamMcpLabel = options.teamMcpLabel ?? 'ACP'
    this.server = new RuntimeSidecarServer({
      backend: this.backend,
      ...(options.sidecarBearerToken === undefined ? {} : { bearerToken: options.sidecarBearerToken }),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
      ...(options.toolRequestTimeoutMs === undefined ? {} : { toolRequestTimeoutMs: options.toolRequestTimeoutMs }),
    })
  }

  async start(host = '127.0.0.1', port = 0): Promise<{ readonly host: string; readonly port: number; readonly endpoint: string }> {
    if (this.teamToolsEnabled) {
      this.mcpHost = new SessionTeamMcpHost({ backend: this.backend, label: this.teamMcpLabel })
      await this.mcpHost.start()
    }
    return await this.server.start(host, port)
  }

  async close(): Promise<void> {
    await this.server.close()
    await this.mcpHost?.close().catch(() => undefined)
    this.mcpHost = undefined
    await this.backend.close()
  }
}
