/** Claude Code ACP sidecar sandbox driver (she-agent-runtime.v1). */

import type { AgentRuntimeClassification } from '@she/protocol'
import { RUNTIME_SIDECAR_CAPABILITIES, SidecarSandboxDriver } from './sidecar-driver-base.js'

export const CLAUDE_CODE_SIDECAR_CAPABILITIES = RUNTIME_SIDECAR_CAPABILITIES

export class ClaudeCodeSandboxDriver extends SidecarSandboxDriver {
  constructor() {
    super({
      kind: 'claude-code',
      displayName: 'Claude Code (ACP)',
      subject: 'Claude',
      transportBaseUrl: 'http://she-claude-code-sidecar',
      credentialRefPath: '/home/agent/.claude',
      credentialPaths: ['/home/agent/.claude', '/home/agent/.claude.json'],
      credentialAvailableLabel: 'Claude Code config directory is present',
      credentialMissingLabel: 'Claude Code config has not been initialized',
      credentialMissingDetail: 'Use the claude-code-acp recipe with model-proxy mode for GLM/Anthropic Messages, or configure Claude Code inside the sandbox.',
      runtimeUnavailableLabel: 'Claude Code ACP sidecar is unavailable',
      concurrencyHint: 'set SHE_CLAUDE_CODE_MAX_CONCURRENT_PROMPTS > 1 to enable concurrency',
      classify: (context): AgentRuntimeClassification => {
        if (context.sandbox.networkMode === 'model-proxy' || context.sandbox.networkMode === 'egress-proxy') {
          return {
            runtimeClass: 'managed',
            authMode: 'host-model-proxy',
            credentialBoundary: 'host-only',
            requiresUserLogin: false,
            detail: 'Claude Code ACP model calls use the Anthropic Messages protocol through the SHE host model proxy; real provider keys stay on the host.',
          }
        }
        return {
          runtimeClass: 'custom',
          authMode: 'sandbox-native-account',
          credentialBoundary: 'long-lived-secret-in-sandbox',
          requiresUserLogin: true,
          detail: 'Claude Code uses sandbox-native Anthropic/GLM account authentication; SHE cannot audit every model call.',
        }
      },
      modelProxy: {
        id: 'model-proxy',
        fallbackPath: '/home/agent/.claude/settings.json',
        configuredLabel: 'Claude Code settings.json is managed for SHE Anthropic Messages model-proxy env',
        statusLabel: status => `Claude Code model-proxy config is ${status}`,
        missingLabel: 'Claude Code model-proxy settings.json is not configured',
        missingDetail: 'Create the sandbox with model-proxy auto-config, or configure ANTHROPIC_BASE_URL in ~/.claude/settings.json.',
      },
      extraDiagnostics: () => ({
        checks: [{
          id: 'agent-preset',
          status: 'ok',
          label: 'Claude Code ACP exposes official configOptions/modes; no SHE preset is injected',
        }],
        info: {
          agentPresets: 'official-acp-config-options',
          workerSubagentPolicy: 'standard',
        },
      }),
    })
  }
}
