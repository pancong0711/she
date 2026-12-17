/** Claude Code ACP harness profile (Claude Agent SDK adapter differences only). */

import type { AcpHarnessProfile } from '@she/agent-runtime'

export const CLAUDE_CODE_ACP_PROFILE: AcpHarnessProfile = {
  adapterId: 'claude-code',
  displayName: 'Claude Code (ACP)',
  defaultBinary: 'claude-agent-acp',
  defaultArgs: [],
  stopReasonLabel: 'Claude',
  defaults: {
    controlTimeoutMs: 60_000,
    promptTimeoutMs: 30 * 60_000,
    closeTimeoutMs: 5_000,
    maxConcurrentPrompts: 2,
  },
  session: {
    resumeMethod: 'session/resume',
    // The pinned adapter implements session/close and session/set_config_option.
    closeOnDispose: true,
    closeCatalogSession: true,
    // Claude Code modes/configOptions are exposed by the ACP adapter; SHE does
    // not invent an agentPreset for them.
  },
  sensitiveEnvKeys: ['SHE_MODEL_PROXY_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'],
}
