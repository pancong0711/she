/** OpenAI Codex ACP sidecar sandbox driver (she-agent-runtime.v1). */

import type { AgentRuntimeClassification } from '@she/protocol'
import { RUNTIME_SIDECAR_CAPABILITIES, SidecarSandboxDriver } from './sidecar-driver-base.js'

export const CODEX_SIDECAR_CAPABILITIES = RUNTIME_SIDECAR_CAPABILITIES

export class CodexSandboxDriver extends SidecarSandboxDriver {
  constructor() {
    super({
      kind: 'codex',
      displayName: 'OpenAI Codex (ACP)',
      subject: 'Codex',
      transportBaseUrl: 'http://she-codex-sidecar',
      credentialRefPath: '/home/agent/.codex',
      credentialPaths: ['/home/agent/.codex'],
      credentialAvailableLabel: 'Codex home/config directory is present',
      credentialMissingLabel: 'Codex config or login has not been initialized',
      credentialMissingDetail: 'Use the codex-acp recipe with model-proxy mode, or initialize Codex inside the sandbox.',
      runtimeUnavailableLabel: 'Codex ACP sidecar is unavailable',
      concurrencyHint: 'set SHE_CODEX_MAX_CONCURRENT_PROMPTS > 1 to enable concurrency',
      classify: (context): AgentRuntimeClassification => {
        if (context.sandbox.networkMode === 'model-proxy' || context.sandbox.networkMode === 'egress-proxy') {
          return {
            runtimeClass: 'managed',
            authMode: 'host-model-proxy',
            credentialBoundary: 'host-only',
            requiresUserLogin: false,
            detail: 'OpenAI Codex ACP model calls use the OpenAI Responses API through the SHE host model proxy via config.toml; real provider keys stay on the host.',
          }
        }
        return {
          runtimeClass: 'custom',
          authMode: 'sandbox-native-account',
          credentialBoundary: 'long-lived-secret-in-sandbox',
          requiresUserLogin: true,
          detail: 'Codex uses sandbox-native ChatGPT or API-key authentication; SHE cannot audit every model call.',
        }
      },
      modelProxy: {
        id: 'model-proxy',
        fallbackPath: '/home/agent/.codex/config.toml',
        configuredLabel: 'Codex config.toml is managed for SHE model_providers.she-proxy (Responses API)',
        statusLabel: status => `Codex model-proxy config is ${status}`,
        missingLabel: 'Codex model-proxy config.toml is not configured',
        missingDetail: 'Recreate the sandbox with model-proxy auto-config, or configure ~/.codex/config.toml with an OpenAI Responses provider.',
      },
      extraDiagnostics: () => ({
        checks: [{
          id: 'agent-preset',
          status: 'ok',
          label: 'Codex ACP exposes official configOptions/modes; no SHE preset is injected',
        }],
        info: {
          agentPresets: 'official-acp-config-options',
          workerSubagentPolicy: 'standard',
        },
      }),
    })
  }
}
