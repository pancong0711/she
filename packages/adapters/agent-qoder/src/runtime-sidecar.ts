/** Qoder runtime sidecar: QoderSdkBackend exposed through the shared SHE runtime protocol. */

import { RuntimeSidecarServer } from '@she/agent-runtime/sidecar'
import { QoderSdkBackend, type QoderSdkBackendOptions } from './backend.js'

export interface QoderRuntimeSidecarOptions extends QoderSdkBackendOptions {
  readonly bearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
}

export class QoderRuntimeSidecar {
  readonly backend: QoderSdkBackend
  private readonly server: RuntimeSidecarServer

  constructor(options: QoderRuntimeSidecarOptions = {}) {
    this.backend = new QoderSdkBackend({
      ...(options.queryFn === undefined ? {} : { queryFn: options.queryFn }),
      ...(options.sdk === undefined ? {} : { sdk: options.sdk }),
      ...(options.resolveAuth === undefined ? {} : { resolveAuth: options.resolveAuth }),
      ...(options.deleteSessionFn === undefined ? {} : { deleteSessionFn: options.deleteSessionFn }),
      ...(options.listModels === undefined ? {} : { listModels: options.listModels }),
      ...(options.createTeamToolServer === undefined ? {} : { createTeamToolServer: options.createTeamToolServer }),
      enableInteractivePermissions: options.enableInteractivePermissions === true
        || process.env.QODER_BRIDGE_ENABLE_INTERACTIVE_PERMISSIONS === 'true',
      enableTeamTools: options.enableTeamTools !== false,
      ...(options.adapterVersion === undefined ? {} : { adapterVersion: options.adapterVersion }),
      ...(options.runtimeVersion === undefined ? {} : { runtimeVersion: options.runtimeVersion }),
      ...(options.now === undefined ? {} : { now: options.now }),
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
  }
}
