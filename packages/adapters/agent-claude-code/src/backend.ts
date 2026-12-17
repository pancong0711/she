/** Claude Code ACP backend implementing the shared SHE ACP runtime contract. */

import {
  AcpSessionBackend,
  type AcpRuntimeBackendOptions,
  type AcpSpawn,
} from '@she/agent-runtime'
import { CLAUDE_CODE_ACP_PROFILE } from './acp-profile.js'

export type ClaudeCodeAcpSpawn = AcpSpawn

export interface ClaudeCodeAcpBackendOptions extends AcpRuntimeBackendOptions {}

/** Long-lived Claude Code ACP backend over the pinned Claude Agent SDK adapter. */
export class ClaudeCodeAcpBackend extends AcpSessionBackend {
  constructor(options: ClaudeCodeAcpBackendOptions = {}) {
    super({
      profile: CLAUDE_CODE_ACP_PROFILE,
      options: {
        ...options,
        args: options.args ?? CLAUDE_CODE_ACP_PROFILE.defaultArgs,
      },
    })
  }
}
