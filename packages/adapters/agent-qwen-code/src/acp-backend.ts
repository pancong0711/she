/** Qwen Code 0.x ACP backend implementing the shared SHE ACP runtime contract. */

import {
  AcpSessionBackend,
  type AcpRuntimeBackendOptions,
  type AcpSpawn,
} from '@she/agent-runtime'
import { QWEN_CODE0_ACP_PROFILE } from './acp-profile.js'

export type QwenCode0AcpSpawn = AcpSpawn

export interface QwenCode0AcpBackendOptions extends AcpRuntimeBackendOptions {}

/** Long-lived Qwen Code 0.x ACP backend over JSON-RPC/NDJSON stdio. */
export class QwenCode0AcpBackend extends AcpSessionBackend {
  constructor(options: QwenCode0AcpBackendOptions = {}) {
    super({
      profile: QWEN_CODE0_ACP_PROFILE,
      options: {
        ...options,
        args: options.args ?? QWEN_CODE0_ACP_PROFILE.defaultArgs,
      },
    })
  }
}
