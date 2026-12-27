/** OpenAI Codex ACP harness profile (codex-acp adapter differences only). */

import { parseAcpPlainModelValue, type AcpHarnessProfile } from '@she/agent-runtime'

export const CODEX_ACP_PROFILE: AcpHarnessProfile = {
  adapterId: 'codex',
  displayName: 'OpenAI Codex (ACP)',
  defaultBinary: 'codex-acp',
  defaultArgs: [],
  stopReasonLabel: 'Codex',
  defaults: {
    controlTimeoutMs: 60_000,
    promptTimeoutMs: 30 * 60_000,
    closeTimeoutMs: 5_000,
    maxConcurrentPrompts: 2,
  },
  session: {
    workspaceAdditionalDirectories: true,
    resumeMethod: 'session/resume',
    closeOnDispose: true,
    closeCatalogSession: true,
    // Codex exposes official ACP configOptions/modes; SHE does not invent an
    // agentPreset or worker no-subagent policy for this harness.
  },
  sensitiveEnvKeys: ['SHE_MODEL_PROXY_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY'],
  models: {
    // codex-acp returns model.slug directly (for example
    // `MiniMax/minimax-m4`), without a provider prefix. Treat the entire value
    // as the model id so slash-containing gateway ids stay intact.
    parseValue: parseAcpPlainModelValue,
  },
}
