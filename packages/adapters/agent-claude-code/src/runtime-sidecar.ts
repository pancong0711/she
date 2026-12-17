/** Claude Code ACP runtime sidecar through the shared ACP sidecar host. */

import { AcpRuntimeSidecar } from '@she/agent-runtime'
import { ClaudeCodeAcpBackend, type ClaudeCodeAcpBackendOptions } from './backend.js'

export interface ClaudeCodeRuntimeSidecarOptions extends ClaudeCodeAcpBackendOptions {
  readonly sidecarBearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  readonly enableTeamTools?: boolean
}

export class ClaudeCodeRuntimeSidecar extends AcpRuntimeSidecar<ClaudeCodeAcpBackend> {
  constructor(options: ClaudeCodeRuntimeSidecarOptions) {
    super({
      backend: new ClaudeCodeAcpBackend({
        ...options,
        enableTeamTools: options.enableTeamTools !== false,
      }),
      ...(options.sidecarBearerToken === undefined ? {} : { sidecarBearerToken: options.sidecarBearerToken }),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
      ...(options.toolRequestTimeoutMs === undefined ? {} : { toolRequestTimeoutMs: options.toolRequestTimeoutMs }),
      enableTeamTools: options.enableTeamTools !== false,
      teamMcpLabel: 'Claude',
    })
  }
}
