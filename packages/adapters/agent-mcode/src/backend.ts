/** MiniMax Code (MCode) ACP backend implementing the shared SHE ACP runtime contract. */

import {
  AcpSessionBackend,
  type AcpRuntimeBackendOptions,
  type AcpSpawn,
} from '@she/agent-runtime'
import { MCODE_ACP_PROFILE } from './acp-profile.js'

export type McodeAcpSpawn = AcpSpawn

export interface McodeAcpBackendOptions extends AcpRuntimeBackendOptions {}

/** Long-lived MiniMax Code ACP backend over JSON-RPC/NDJSON stdio. */
export class McodeAcpBackend extends AcpSessionBackend {
  constructor(options: McodeAcpBackendOptions = {}) {
    super({
      profile: MCODE_ACP_PROFILE,
      options: {
        ...options,
        args: options.args ?? MCODE_ACP_PROFILE.defaultArgs,
      },
    })
  }
}
