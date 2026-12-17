/** Kimi Code ACP runtime sidecar through the shared ACP sidecar host. */

import { AcpRuntimeSidecar } from '@she/agent-runtime'
import { KimiAcpBackend, type KimiAcpBackendOptions } from './backend.js'

export interface KimiRuntimeSidecarOptions extends KimiAcpBackendOptions {
  readonly sidecarBearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  readonly enableTeamTools?: boolean
}

export class KimiRuntimeSidecar {
  readonly backend: KimiAcpBackend
  private readonly host: AcpRuntimeSidecar<KimiAcpBackend>

  constructor(options: KimiRuntimeSidecarOptions) {
    this.backend = new KimiAcpBackend({
      ...options,
      enableTeamTools: options.enableTeamTools !== false,
    })
    this.host = new AcpRuntimeSidecar({
      backend: this.backend,
      ...(options.sidecarBearerToken === undefined ? {} : { sidecarBearerToken: options.sidecarBearerToken }),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
      ...(options.toolRequestTimeoutMs === undefined ? {} : { toolRequestTimeoutMs: options.toolRequestTimeoutMs }),
      enableTeamTools: options.enableTeamTools !== false,
      teamMcpLabel: 'Kimi',
    })
  }

  async start(host = '127.0.0.1', port = 0): Promise<{ readonly host: string; readonly port: number; readonly endpoint: string }> {
    return await this.host.start(host, port)
  }

  async close(): Promise<void> {
    await this.host.close()
  }
}
