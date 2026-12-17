/** Kimi Code ACP backend implementing the shared SHE ACP runtime contract. */

import {
  AcpSessionBackend,
  type AcpRuntimeBackendOptions,
  type AcpSpawn,
} from '@she/agent-runtime'
import { KIMI_ACP_PROFILE } from './acp-profile.js'

export type KimiAcpSpawn = AcpSpawn

export interface KimiAcpBackendOptions extends AcpRuntimeBackendOptions {}

/** Long-lived Kimi Code ACP backend over JSON-RPC/NDJSON stdio. */
export class KimiAcpBackend extends AcpSessionBackend {
  constructor(options: KimiAcpBackendOptions = {}) {
    super({
      profile: KIMI_ACP_PROFILE,
      options: {
        ...options,
        args: options.args ?? KIMI_ACP_PROFILE.defaultArgs,
      },
    })
  }
}
