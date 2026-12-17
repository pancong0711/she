/** Qwen Code 0.x ACP runtime sidecar through the shared ACP sidecar host. */

import { AcpRuntimeSidecar } from '@she/agent-runtime'
import { QwenCode0AcpBackend, type QwenCode0AcpBackendOptions } from './acp-backend.js'

export interface QwenCode0AcpRuntimeSidecarOptions extends QwenCode0AcpBackendOptions {
  readonly sidecarBearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  readonly enableTeamTools?: boolean
}

export class QwenCode0AcpRuntimeSidecar extends AcpRuntimeSidecar<QwenCode0AcpBackend> {
  constructor(options: QwenCode0AcpRuntimeSidecarOptions) {
    super({
      backend: new QwenCode0AcpBackend({
        ...options,
        enableTeamTools: options.enableTeamTools !== false,
      }),
      ...(options.sidecarBearerToken === undefined ? {} : { sidecarBearerToken: options.sidecarBearerToken }),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
      ...(options.toolRequestTimeoutMs === undefined ? {} : { toolRequestTimeoutMs: options.toolRequestTimeoutMs }),
      enableTeamTools: options.enableTeamTools !== false,
      teamMcpLabel: 'Qwen',
    })
  }
}
