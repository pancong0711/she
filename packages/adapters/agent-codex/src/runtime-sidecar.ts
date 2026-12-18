/** OpenAI Codex ACP runtime sidecar through the shared ACP sidecar host. */

import { AcpRuntimeSidecar } from '@she/agent-runtime'
import { CodexAcpBackend, type CodexAcpBackendOptions } from './backend.js'

export interface CodexRuntimeSidecarOptions extends CodexAcpBackendOptions {
  readonly sidecarBearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  readonly enableTeamTools?: boolean
}

export class CodexRuntimeSidecar extends AcpRuntimeSidecar<CodexAcpBackend> {
  constructor(options: CodexRuntimeSidecarOptions) {
    super({
      backend: new CodexAcpBackend({
        ...options,
        enableTeamTools: options.enableTeamTools !== false,
      }),
      ...(options.sidecarBearerToken === undefined ? {} : { sidecarBearerToken: options.sidecarBearerToken }),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
      ...(options.toolRequestTimeoutMs === undefined ? {} : { toolRequestTimeoutMs: options.toolRequestTimeoutMs }),
      enableTeamTools: options.enableTeamTools !== false,
      teamMcpLabel: 'Codex',
    })
  }
}
