/** dsh ACP runtime sidecar through the shared SHE runtime WebService protocol. */

import { RuntimeSidecarServer } from '@she/agent-runtime/sidecar'
import { DshAcpBackend, type DshAcpBackendOptions } from './backend.js'
import { DshAcpModeBackend, dshMinimalSessionStatePath, type DshAcpMode, type DshTeamToolBackend } from './mode-backend.js'
import { DshTeamMcpServer } from './mcp-server.js'

export interface DshRuntimeSidecarOptions extends DshAcpBackendOptions {
  readonly sidecarBearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  readonly enableTeamTools?: boolean
  /** Default composition when a session does not specify one (default `standard`). */
  readonly defaultMode?: DshAcpMode
  /**
   * Overlay patch paths that turn an `acp` dsh process into the minimal
   * composition. When non-empty, the sidecar runs two dsh ACP backends
   * (standard + minimal) and routes each Session by its `agentPreset`.
   */
  readonly minimalPatchPaths?: readonly string[]
}

export class DshRuntimeSidecar {
  readonly backend: DshTeamToolBackend
  private readonly server: RuntimeSidecarServer
  private readonly teamToolsEnabled: boolean
  private mcpServer: DshTeamMcpServer | undefined

  constructor(options: DshRuntimeSidecarOptions) {
    const {
      sidecarBearerToken: _sidecarBearerToken,
      maxBodyBytes: _maxBodyBytes,
      toolRequestTimeoutMs: _toolRequestTimeoutMs,
      enableTeamTools: _enableTeamTools,
      defaultMode: _defaultMode,
      minimalPatchPaths: _minimalPatchPaths,
      ...backendConfig
    } = options
    const backendOptions: DshAcpBackendOptions = {
      ...backendConfig,
      enableTeamTools: options.enableTeamTools !== false,
    }
    const minimalPatchPaths = (options.minimalPatchPaths ?? [])
      .map(item => item.trim())
      .filter(item => item !== '')
    this.teamToolsEnabled = options.enableTeamTools !== false
    if (minimalPatchPaths.length === 0) {
      this.backend = new DshAcpBackend(backendOptions)
    } else {
      const standard = new DshAcpBackend({
        ...backendOptions,
        patchPaths: backendOptions.patchPaths ?? [],
      })
      const minimalStatePath = dshMinimalSessionStatePath(backendOptions.sessionStatePath)
      const minimal = new DshAcpBackend({
        ...backendOptions,
        patchPaths: [...(backendOptions.patchPaths ?? []), ...minimalPatchPaths],
        ...(minimalStatePath === undefined ? {} : { sessionStatePath: minimalStatePath }),
      })
      this.backend = new DshAcpModeBackend({
        standard,
        minimal,
        ...(options.defaultMode === undefined ? {} : { defaultMode: options.defaultMode }),
      })
    }
    this.server = new RuntimeSidecarServer({
      backend: this.backend,
      ...(options.sidecarBearerToken === undefined ? {} : { bearerToken: options.sidecarBearerToken }),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
      ...(options.toolRequestTimeoutMs === undefined ? {} : { toolRequestTimeoutMs: options.toolRequestTimeoutMs }),
    })
  }

  async start(host = '127.0.0.1', port = 0): Promise<{ readonly host: string; readonly port: number; readonly endpoint: string }> {
    if (this.teamToolsEnabled) {
      this.mcpServer = new DshTeamMcpServer({
        authenticate: token => this.backend.hasTeamToolToken(token),
        callTool: async (sessionToken, toolName, input) =>
          await this.backend.callTeamTool(sessionToken, toolName, input),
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
