/** MiniMax Code (MCode) official ACP harness profile (differences only). */

import type { AcpHarnessProfile } from '@she/agent-runtime'

export const MCODE_ACP_PROFILE: AcpHarnessProfile = {
  adapterId: 'mcode',
  displayName: 'MiniMax Code (ACP)',
  defaultBinary: 'mcode',
  defaultArgs: ['acp'],
  stopReasonLabel: 'MCode',
  defaults: {
    controlTimeoutMs: 30_000,
    promptTimeoutMs: 30 * 60_000,
    closeTimeoutMs: 5_000,
    maxConcurrentPrompts: 2,
  },
  session: {
    workspaceAdditionalDirectories: true,
    resumeMethod: 'session/resume',
    closeOnDispose: true,
    closeCatalogSession: true,
    // MCode has no official ACP preset/minimal concept; official modes are
    // default/plan and configOptions are exposed via ACP.
  },
  sensitiveEnvKeys: ['SHE_MODEL_PROXY_API_KEY'],
}
