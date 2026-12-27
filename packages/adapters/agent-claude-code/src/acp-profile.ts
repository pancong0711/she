/** Claude Code ACP harness profile (Claude Agent SDK adapter differences only). */

import {
  parseAcpPlainModelValue,
  type AcpHarnessProfile,
  type AcpModelValueParser,
} from '@she/agent-runtime'

/**
 * Claude Code always prepends ACP's synthetic `default` model row even when
 * settings.availableModels lists real route models. SHE exposes concrete model
 * IDs only so the Agent model picker matches the model-proxy allowlist and the
 * other ACP harnesses.
 */
const parseClaudeCodeModelValue: AcpModelValueParser = (value, group) => {
  if (value.trim().toLowerCase() === 'default') return undefined
  return parseAcpPlainModelValue(value, group)
}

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
    workspaceAdditionalDirectories: true,
    resumeMethod: 'session/resume',
    // The pinned adapter implements session/close and session/set_config_option.
    closeOnDispose: true,
    closeCatalogSession: true,
    // Claude Code modes/configOptions are exposed by the ACP adapter; SHE does
    // not invent an agentPreset for them.
  },
  models: {
    parseValue: parseClaudeCodeModelValue,
  },
  sensitiveEnvKeys: ['SHE_MODEL_PROXY_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'],
}
