/** Kimi Code ACP runtime sidecar through the shared ACP sidecar host. */

import { AcpRuntimeSidecar } from '@she/agent-runtime'
import { KimiAcpBackend, type KimiAcpBackendOptions } from './backend.js'

export interface KimiRuntimeSidecarOptions extends KimiAcpBackendOptions {
  readonly sidecarBearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  readonly enableTeamTools?: boolean
}

export class KimiRuntimeSidecar extends AcpRuntimeSidecar<KimiAcpBackend> {
  constructor(options: KimiRuntimeSidecarOptions) {
    super({
      backend: new KimiAcpBackend({
        ...options,
        enableTeamTools: options.enableTeamTools !== false,
      }),
      ...(options.sidecarBearerToken === undefined ? {} : { sidecarBearerToken: options.sidecarBearerToken }),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
      ...(options.toolRequestTimeoutMs === undefined ? {} : { toolRequestTimeoutMs: options.toolRequestTimeoutMs }),
      enableTeamTools: options.enableTeamTools !== false,
      teamMcpLabel: 'Kimi',
    })
  }
}
