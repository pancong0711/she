/** MiniMax Code (MCode) ACP sidecar sandbox driver (she-agent-runtime.v1). */

import type { AgentRuntimeClassification } from '@she/protocol'
import { RUNTIME_SIDECAR_CAPABILITIES, SidecarSandboxDriver } from './sidecar-driver-base.js'

export const MCODE_SIDECAR_CAPABILITIES = RUNTIME_SIDECAR_CAPABILITIES

export class McodeSandboxDriver extends SidecarSandboxDriver {
  constructor() {
    super({
      kind: 'mcode',
      displayName: 'MiniMax Code (ACP)',
      subject: 'MCode',
      transportBaseUrl: 'http://she-mcode-sidecar',
      credentialRefPath: '/home/agent/.minimax',
      credentialPaths: ['/home/agent/.minimax', '/home/agent/.config/minimax'],
      credentialAvailableLabel: 'MiniMax Code data directory is present',
      credentialMissingLabel: 'MiniMax Code config is not initialized yet',
      credentialMissingDetail: 'Use the mcode-acp recipe with model-proxy mode, or initialize MCode inside the sandbox.',
      runtimeUnavailableLabel: 'MCode ACP sidecar is unavailable',
      concurrencyHint: 'set SHE_MCODE_MAX_CONCURRENT_PROMPTS > 1 to enable concurrency',
      classify: (context): AgentRuntimeClassification => {
        if (context.sandbox.networkMode === 'model-proxy' || context.sandbox.networkMode === 'egress-proxy') {
          return {
            runtimeClass: 'managed',
            authMode: 'host-model-proxy',
            credentialBoundary: 'host-only',
            requiresUserLogin: false,
            detail: 'MiniMax Code ACP model calls are routed through the SHE host model proxy via custom_provider; real provider keys stay on the host.',
          }
        }
        return {
          runtimeClass: 'custom',
          authMode: 'sandbox-native-account',
          credentialBoundary: 'long-lived-secret-in-sandbox',
          requiresUserLogin: true,
          detail: 'MiniMax Code uses sandbox-native account/provider authentication; SHE cannot audit every model call.',
        }
      },
      modelProxy: {
        id: 'model-proxy',
        fallbackPath: '/home/agent/.minimax/config.yaml',
        configuredLabel: 'MCode config.yaml is managed for SHE custom_provider',
        statusLabel: status => `MCode model-proxy config is ${status}`,
        missingLabel: 'MCode model-proxy config.yaml is not configured',
        missingDetail: 'Recreate the sandbox with model-proxy auto-config, or configure ~/.minimax/config.yaml manually.',
      },
      extraDiagnostics: ({ sandbox }) => {
        const verifiedNoSubagent = sandbox.agentId === 'mcode-acp-no-subagent'
        return {
          checks: [{
            id: 'agent-preset',
            status: verifiedNoSubagent ? 'ok' : 'warn',
            label: verifiedNoSubagent
              ? 'MCode experimental no-subagent policy is enabled after ACP verification'
              : 'MiniMax Code ACP runs official standard; no-subagent delegation policy is not yet verified',
            ...(verifiedNoSubagent ? {} : {
              detail: 'agents.default.features.delegation:false requires a real mcode acp probe before SHE enables mcode-acp-no-subagent.',
            }),
          }],
          info: {
            agentPresets: 'official-acp-modes',
            workerSubagentPolicy: verifiedNoSubagent ? 'experimental no-subagent' : 'standard',
          },
        }
      },
    })
  }
}
