/** Kimi Code ACP sidecar sandbox driver (she-agent-runtime.v1). */

import type { AgentRuntimeClassification } from '@she/protocol'
import { RUNTIME_SIDECAR_CAPABILITIES, SidecarSandboxDriver } from './sidecar-driver-base.js'

export const KIMI_SIDECAR_CAPABILITIES = RUNTIME_SIDECAR_CAPABILITIES

export class KimiSandboxDriver extends SidecarSandboxDriver {
  constructor() {
    super({
      kind: 'kimi',
      displayName: 'Kimi Code (ACP)',
      subject: 'Kimi',
      transportBaseUrl: 'http://she-kimi-sidecar',
      credentialRefPath: '/home/agent/.kimi-code',
      credentialPaths: ['/home/agent/.kimi-code', '/home/agent/.config/kimi-code'],
      credentialAvailableLabel: 'Kimi Code home/config directory is present',
      credentialMissingLabel: 'Kimi Code config or login has not been initialized',
      credentialMissingDetail: 'Use the kimi-acp-no-subagent recipe with model-proxy mode, or initialize Kimi config inside the sandbox.',
      runtimeUnavailableLabel: 'Kimi ACP sidecar is unavailable',
      concurrencyHint: 'set SHE_KIMI_MAX_CONCURRENT_PROMPTS > 1 to enable concurrency',
      classify: (context): AgentRuntimeClassification => {
        if (context.sandbox.networkMode === 'model-proxy' || context.sandbox.networkMode === 'egress-proxy') {
          return {
            runtimeClass: 'managed',
            authMode: 'host-model-proxy',
            credentialBoundary: 'host-only',
            requiresUserLogin: false,
            detail: 'Kimi Code ACP model calls are routed through the SHE host model proxy via config.toml; real provider keys stay on the host.',
          }
        }
        return {
          runtimeClass: 'custom',
          authMode: 'sandbox-native-account',
          credentialBoundary: 'long-lived-secret-in-sandbox',
          requiresUserLogin: true,
          detail: 'Kimi Code uses sandbox-native account/provider authentication; SHE cannot audit every model call.',
        }
      },
      modelProxy: {
        id: 'model-proxy',
        fallbackPath: '/home/agent/.kimi-code/config.toml',
        configuredLabel: 'Kimi config.toml is managed for SHE she-proxy and official [tools] policy',
        statusLabel: status => `Kimi model-proxy config is ${status}`,
        missingLabel: 'Kimi model-proxy config.toml is not configured',
        missingDetail: 'Recreate the sandbox with model-proxy auto-config, or configure ~/.kimi-code/config.toml manually.',
      },
      extraDiagnostics: ({ sandbox }) => {
        const noSubagent = sandbox.agentId === 'kimi-acp-no-subagent'
        return {
          checks: [{
            id: 'agent-preset',
            status: 'ok',
            label: noSubagent
              ? 'Kimi worker uses official config.toml [tools] disabled=["Agent","AgentSwarm"]; ACP modes remain official'
              : 'Kimi ACP exposes official modes; no SHE preset is injected',
          }],
          info: {
            agentPresets: 'official-acp-modes',
            workerSubagentPolicy: noSubagent ? 'disabled (official [tools])' : 'standard',
          },
        }
      },
    })
  }
}
