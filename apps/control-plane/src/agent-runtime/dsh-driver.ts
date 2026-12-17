/** dsh ACP sidecar sandbox driver (she-agent-runtime.v1). */

import type { AgentRuntimeClassification } from '@she/protocol'
import { RUNTIME_SIDECAR_CAPABILITIES, SidecarSandboxDriver } from './sidecar-driver-base.js'

export const DSH_CAPABILITIES = RUNTIME_SIDECAR_CAPABILITIES

export class DshSandboxDriver extends SidecarSandboxDriver {
  constructor() {
    super({
      kind: 'dsh',
      displayName: 'dsh (ACP)',
      subject: 'dsh',
      transportBaseUrl: 'http://she-dsh-sidecar',
      credentialRefPath: '/home/agent/.dsh',
      credentialPaths: ['/home/agent/.dsh/profiles/acp', '/home/agent/.dsh/profiles/acp-minimal', '/home/agent/.dsh'],
      credentialAvailableLabel: 'dsh ACP home/profile is present',
      credentialMissingLabel: 'dsh home/profile has not been initialized',
      credentialMissingDetail: 'The sidecar initializes the ACP profile on first health check; run it once inside the sandbox and configure provider auth.',
      runtimeUnavailableLabel: 'dsh ACP sidecar is unavailable',
      concurrencyHint: 'set SHE_DSH_MAX_CONCURRENT_PROMPTS > 1 to enable concurrency',
      classify: (context): AgentRuntimeClassification => {
        if (context.sandbox.networkMode === 'model-proxy') {
          return {
            runtimeClass: 'managed',
            authMode: 'host-model-proxy',
            credentialBoundary: 'host-only',
            requiresUserLogin: false,
            detail: 'dsh ACP model calls are routed through the SHE host-side model proxy capability.',
          }
        }
        return {
          runtimeClass: 'custom',
          authMode: 'sandbox-native-account',
          credentialBoundary: 'long-lived-secret-in-sandbox',
          requiresUserLogin: true,
          detail: 'dsh uses sandbox-native account/provider authentication; SHE cannot audit every model call.',
        }
      },
      modelProxy: {
        id: 'profile-patch',
        fallbackPath: '/home/agent/.dsh/profiles/acp/cordis.patch.yml',
        configuredLabel: 'SHE model-proxy dsh profile patch is configured',
        statusLabel: status => `dsh profile patch is ${status}`,
        missingLabel: 'dsh model-proxy profile patch is not configured',
        missingDetail: 'Create the sandbox with dsh auto-config enabled or attach a user profile that routes through the SHE model proxy.',
      },
      extraDiagnostics: ({ capabilities, agentConfig }) => {
        const agentPresetsAvailable = capabilities.includes('session.agent-preset')
        return {
          checks: [{
            id: 'agent-preset',
            status: agentPresetsAvailable ? 'ok' : 'warn',
            label: agentPresetsAvailable
              ? 'dsh sidecar supports per-session standard/minimal Agent presets'
              : 'dsh sidecar does not advertise per-session Agent presets',
            ...(agentPresetsAvailable
              ? {}
              : { detail: 'Rebuild/restart the dsh ACP sidecar with the dual-backend image (SHE_DSH_MINIMAL_PATCH_PATH) to enable session-level standard/minimal routing.' }),
          }],
          info: {
            agentPresets: agentPresetsAvailable ? 'standard,minimal' : 'unavailable',
            ...(agentConfig === undefined ? {} : {
              profilePatchStatus: agentConfig.status,
              ...(agentConfig.path === undefined ? {} : { profilePatchPath: agentConfig.path }),
            }),
          },
        }
      },
    })
  }
}
