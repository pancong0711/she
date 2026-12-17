/** Qwen Code 0.x ACP sidecar driver (she-agent-runtime.v1). */

import type { AgentRuntimeClassification } from '@she/protocol'
import { RUNTIME_SIDECAR_CAPABILITIES, SidecarSandboxDriver } from './sidecar-driver-base.js'

export const QWEN_CODE0_SIDECAR_CAPABILITIES = RUNTIME_SIDECAR_CAPABILITIES

export class QwenCode0SidecarSandboxDriver extends SidecarSandboxDriver {
  constructor() {
    super({
      kind: 'qwen-code-0',
      displayName: 'Qwen Code 0',
      subject: 'Qwen',
      transportBaseUrl: 'http://she-qwen-code0-sidecar',
      credentialRefPath: '/home/agent/.qwen',
      credentialPaths: ['/home/agent/.qwen', '/home/agent/.config/qwen'],
      credentialAvailableLabel: 'Qwen Code auth directory is present',
      credentialMissingLabel: 'Qwen Code auth has not been configured',
      credentialMissingDetail: 'Run Qwen Code auth inside the sandbox; SHE never reads provider secret values.',
      runtimeUnavailableLabel: 'Qwen Code 0 sidecar is unavailable',
      concurrencyHint: 'use ACP backend and set SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS > 1',
      classify: (context): AgentRuntimeClassification => {
        if (context.sandbox.networkMode === 'model-proxy' || context.sandbox.networkMode === 'egress-proxy') {
          return {
            runtimeClass: 'managed',
            authMode: 'host-model-proxy',
            credentialBoundary: 'host-only',
            requiresUserLogin: false,
            detail: 'Qwen Code 0 model calls are routed through the SHE host-side model proxy capability.',
          }
        }
        return {
          runtimeClass: 'custom',
          authMode: 'sandbox-native-account',
          credentialBoundary: 'long-lived-secret-in-sandbox',
          requiresUserLogin: true,
          detail: 'Qwen Code 0 uses sandbox-native account/provider authentication; SHE cannot audit every model call.',
        }
      },
      modelProxy: {
        id: 'model-proxy',
        fallbackPath: '/home/agent/.qwen/settings.json',
        configuredLabel: 'SHE model-proxy Qwen settings writer is configured',
        statusLabel: status => `Qwen model-proxy config is ${status}`,
        missingLabel: 'Qwen model-proxy settings.json is not configured',
        missingDetail: 'Create the sandbox with model-proxy auto-config enabled, or configure ~/.qwen/settings.json for SHE she-proxy.',
      },
    })
  }
}
