/** MiniMax Code (MCode) ACP runtime sidecar through the shared ACP sidecar host. */

import { AcpRuntimeSidecar } from '@she/agent-runtime'
import { McodeAcpBackend, type McodeAcpBackendOptions } from './backend.js'

export interface McodeRuntimeSidecarOptions extends McodeAcpBackendOptions {
  readonly sidecarBearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  readonly enableTeamTools?: boolean
}

export class McodeRuntimeSidecar {
  readonly backend: McodeAcpBackend
  private readonly host: AcpRuntimeSidecar<McodeAcpBackend>

  constructor(options: McodeRuntimeSidecarOptions) {
    this.backend = new McodeAcpBackend({
      ...options,
      enableTeamTools: options.enableTeamTools !== false,
    })
    this.host = new AcpRuntimeSidecar({
      backend: this.backend,
      ...(options.sidecarBearerToken === undefined ? {} : { sidecarBearerToken: options.sidecarBearerToken }),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
      ...(options.toolRequestTimeoutMs === undefined ? {} : { toolRequestTimeoutMs: options.toolRequestTimeoutMs }),
      enableTeamTools: options.enableTeamTools !== false,
      teamMcpLabel: 'MCode',
    })
  }

  async start(host = '127.0.0.1', port = 0): Promise<{ readonly host: string; readonly port: number; readonly endpoint: string }> {
    return await this.host.start(host, port)
  }

  async close(): Promise<void> {
    await this.host.close()
  }
}
