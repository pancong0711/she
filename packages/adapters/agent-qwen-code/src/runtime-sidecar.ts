/** Qwen Code 0.x runtime sidecar: daemon backend through the shared SHE runtime protocol. */

import { RuntimeSidecarServer } from '@she/agent-runtime/sidecar'
import { QwenCode0DaemonBackend, type QwenCode0DaemonBackendOptions } from './backend.js'

export interface QwenCode0RuntimeSidecarOptions extends QwenCode0DaemonBackendOptions {
  readonly sidecarBearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
}

export class QwenCode0RuntimeSidecar {
  readonly backend: QwenCode0DaemonBackend
  private readonly server: RuntimeSidecarServer

  constructor(options: QwenCode0RuntimeSidecarOptions) {
    this.backend = new QwenCode0DaemonBackend(options)
    this.server = new RuntimeSidecarServer({
      backend: this.backend,
      ...(options.sidecarBearerToken === undefined ? {} : { bearerToken: options.sidecarBearerToken }),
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
