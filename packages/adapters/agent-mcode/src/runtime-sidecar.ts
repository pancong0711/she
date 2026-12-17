/** MiniMax Code (MCode) ACP runtime sidecar through the shared ACP sidecar host. */

import { AcpRuntimeSidecar } from '@she/agent-runtime'
import { McodeAcpBackend, type McodeAcpBackendOptions } from './backend.js'

export interface McodeRuntimeSidecarOptions extends McodeAcpBackendOptions {
  readonly sidecarBearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  readonly enableTeamTools?: boolean
}

export class McodeRuntimeSidecar extends AcpRuntimeSidecar<McodeAcpBackend> {
  constructor(options: McodeRuntimeSidecarOptions) {
    super({
      backend: new McodeAcpBackend({
        ...options,
        enableTeamTools: options.enableTeamTools !== false,
      }),
      ...(options.sidecarBearerToken === undefined ? {} : { sidecarBearerToken: options.sidecarBearerToken }),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
      ...(options.toolRequestTimeoutMs === undefined ? {} : { toolRequestTimeoutMs: options.toolRequestTimeoutMs }),
      enableTeamTools: options.enableTeamTools !== false,
      teamMcpLabel: 'MCode',
    })
  }
}
