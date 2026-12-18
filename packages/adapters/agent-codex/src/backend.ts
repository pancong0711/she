/** OpenAI Codex ACP backend implementing the shared SHE ACP runtime contract. */

import {
  AcpSessionBackend,
  type AcpRuntimeBackendOptions,
  type AcpSpawn,
} from '@she/agent-runtime'
import { CODEX_ACP_PROFILE } from './acp-profile.js'

export type CodexAcpSpawn = AcpSpawn

export interface CodexAcpBackendOptions extends AcpRuntimeBackendOptions {}

/** Long-lived Codex ACP backend over the pinned @agentclientprotocol/codex-acp bridge. */
export class CodexAcpBackend extends AcpSessionBackend {
  constructor(options: CodexAcpBackendOptions = {}) {
    super({
      profile: CODEX_ACP_PROFILE,
      options: {
        ...options,
        args: options.args ?? CODEX_ACP_PROFILE.defaultArgs,
      },
    })
  }
}
