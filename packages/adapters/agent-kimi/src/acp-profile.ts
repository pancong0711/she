/** Kimi Code official ACP harness profile (differences only). */

import type { AcpHarnessProfile } from '@she/agent-runtime'

export const KIMI_ACP_PROFILE: AcpHarnessProfile = {
  adapterId: 'kimi',
  displayName: 'Kimi Code (ACP)',
  defaultBinary: 'kimi',
  defaultArgs: ['acp'],
  stopReasonLabel: 'Kimi',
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
    // Kimi has no official ACP preset/minimal concept. Never persist a caller
    // supplied agentPreset into RuntimeSessionView.
  },
  sensitiveEnvKeys: ['SHE_MODEL_PROXY_API_KEY'],
}
