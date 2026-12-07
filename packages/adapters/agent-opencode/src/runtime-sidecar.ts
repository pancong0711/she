/** OpenCode runtime sidecar: OpenCodeHttpBackend through the shared SHE runtime protocol. */

import { RuntimeSidecarServer } from '@she/agent-runtime/sidecar'
import { OpenCodeHttpBackend, type OpenCodeHttpBackendOptions } from './backend.js'

export interface OpenCodeRuntimeSidecarOptions extends OpenCodeHttpBackendOptions {
  readonly bearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
}

export class OpenCodeRuntimeSidecar {
  readonly backend: OpenCodeHttpBackend
  private readonly server: RuntimeSidecarServer

  constructor(options: OpenCodeRuntimeSidecarOptions) {
    this.backend = new OpenCodeHttpBackend({
      ...options,
      enableTeamTools: options.enableTeamTools !== false,
    })
    this.server = new RuntimeSidecarServer({
      backend: this.backend,
      ...(options.bearerToken === undefined ? {} : { bearerToken: options.bearerToken }),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
      ...(options.toolRequestTimeoutMs === undefined ? {} : { toolRequestTimeoutMs: options.toolRequestTimeoutMs }),
    })
  }

  async start(host = '127.0.0.1', port = 0): Promise<{ readonly host: string; readonly port: number; readonly endpoint: string }> {
    return await this.server.start(host, port)
  }

  async close(): Promise<void> {
    await this.server.close()
    await this.backend.close()
  }
}
