/** Non-secret provider configuration writers for sandbox agents using the model-proxy sidecar. */

import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { SandboxModelProxyAgentConfigView } from '@she/protocol'
import type {
  AgentModelProxyConfigInput,
  AgentModelProxyRouteInput,
  ModelProxyWriterContext,
  ResolvedAgentModelRoute,
} from './model-proxy-writers/types.js'
import { uniqueModels } from './model-proxy-writers/types.js'
import { configureOpenCode } from './model-proxy-writers/opencode.js'
import { configureQwen } from './model-proxy-writers/qwen.js'
import { configureKimi } from './model-proxy-writers/kimi.js'
import { configureMcode } from './model-proxy-writers/mcode.js'
import { configurePi } from './model-proxy-writers/pi.js'
import { configureDsh } from './model-proxy-writers/dsh.js'
import { configureClaudeCode } from './model-proxy-writers/claude-code.js'
import { configureCodex } from './model-proxy-writers/codex.js'
import { readConfigText, writeConfigText } from './model-proxy-writers/config-io.js'

export type { AgentModelProxyConfigInput, AgentModelProxyRouteInput }

function resolveAgentModelRoutes(input: AgentModelProxyConfigInput): readonly ResolvedAgentModelRoute[] {
  const declared: readonly AgentModelProxyRouteInput[] = input.routes === undefined || input.routes.length === 0
    ? [{
        id: 'default',
        provider: 'she-proxy',
        endpoint: input.endpoint,
        ...(input.upstreamBaseUrl === undefined ? {} : { upstreamBaseUrl: input.upstreamBaseUrl }),
        allowedModels: input.allowedModels ?? [],
      }]
    : input.routes
  const single = declared.length === 1
  return declared.map(route => {
    const id = route.id.trim()
    const providerKey = single ? 'she-proxy' : `she-proxy-${id}`
    return {
      id,
      provider: route.provider,
      ...(route.upstreamBaseUrl === undefined ? {} : { upstreamBaseUrl: route.upstreamBaseUrl }),
      endpoint: route.endpoint,
      models: uniqueModels(route.allowedModels),
      ...(route.apiProtocols === undefined ? {} : { apiProtocols: route.apiProtocols }),
      ...(route.models === undefined ? {} : { modelMetadata: route.models }),
      providerKey,
    }
  }).filter(route => route.models.length > 0)
}

function normalizeAgentKind(agentKind: string): string {
  return agentKind === 'qwen-code' || agentKind === 'qwen-code-0' || agentKind === 'qwen'
    ? 'qwen'
    : agentKind === 'kimi-code' || agentKind === 'kimicode'
      ? 'kimi'
      : agentKind === 'mcode' || agentKind === 'mcode-acp' || agentKind === 'minimax' || agentKind === 'minimax-code' || agentKind === 'minimax_code'
        ? 'mcode'
        : agentKind === 'zcode-acp' || agentKind === 'zcode'
          ? 'zcode'
          : agentKind === 'claude' || agentKind === 'claude-code' || agentKind === 'claude-code-acp' || agentKind === 'claude-agent-acp'
            ? 'claude-code'
            : agentKind === 'codex' || agentKind === 'codex-acp' || agentKind === 'openai-codex' || agentKind === 'codex-cli'
              ? 'codex'
              : agentKind
}


const MANAGED_AGENT_CONFIG_PATHS = [
  '.config/she/model-proxy.json',
  '.config/opencode/opencode.jsonc',
  '.qwen/settings.json',
  '.kimi-code/config.toml',
  '.minimax/config.yaml',
  '.pi/agent/models.json',
  '.dsh/profiles/headless/cordis.patch.yml',
  '.dsh/profiles/acp/cordis.patch.yml',
  '.claude/settings.json',
  '.codex/config.toml',
  '.codex/she-model-catalog.json',
] as const

export interface AgentModelProxyConfigSnapshot {
  /** Restore every managed config file to its pre-update contents. */
  restore(): Promise<void>
}

/**
 * Snapshot all files that SHE's model-proxy writers may modify. The snapshot
 * only covers non-secret provider discovery/config files; capability tokens
 * live outside the sandbox home and are handled by the broker transaction.
 */
export async function snapshotAgentModelProxyConfig(homeRoot: string): Promise<AgentModelProxyConfigSnapshot> {
  const snapshots: Array<{
    readonly path: string
    readonly exists: boolean
    readonly text?: string
  }> = []
  for (const relativePath of MANAGED_AGENT_CONFIG_PATHS) {
    const path = join(homeRoot, relativePath)
    try {
      const current = await readConfigText(path)
      snapshots.push({
        path,
        exists: current.exists,
        ...(current.text === undefined ? {} : { text: current.text }),
      })
    } catch {
      // Writers preserve unreadable/symlink config paths; do not restore them.
    }
  }
  return {
    async restore(): Promise<void> {
      for (const snapshot of [...snapshots].reverse()) {
        if (snapshot.exists) {
          await writeConfigText(snapshot.path, snapshot.text ?? '')
        } else {
          await rm(snapshot.path, { force: true })
        }
      }
    },
  }
}

/** Writes a provider config when SHE knows the agent's native config format. */
export async function configureAgentForModelProxy(input: AgentModelProxyConfigInput): Promise<SandboxModelProxyAgentConfigView> {
  const agentKind = input.agentKind.trim().toLowerCase()
  const normalized = normalizeAgentKind(agentKind)
  const routes = resolveAgentModelRoutes(input)
  if (routes.length === 0) {
    return {
      status: 'skipped',
      agentKind: normalized,
      detail: 'allowedModels is empty; use /home/agent/.config/she/model-proxy.json and SHE_MODEL_PROXY_* environment variables',
    }
  }
  const context: ModelProxyWriterContext = {
    input,
    routes,
    primaryEndpoint: routes[0]!.endpoint,
    primaryModels: routes[0]!.models,
  }
  try {
    if (normalized === 'opencode') return await configureOpenCode(context)
    if (normalized === 'qwen') return await configureQwen(context)
    if (normalized === 'kimi') return await configureKimi(context)
    if (normalized === 'mcode') return await configureMcode(context)
    if (normalized === 'pi') return await configurePi(context)
    if (normalized === 'dsh') return await configureDsh(context)
    if (normalized === 'claude-code') return await configureClaudeCode(context)
    if (normalized === 'codex') return await configureCodex(context)
    if (normalized === 'hermes') {
      return {
        status: 'unsupported', agentKind: normalized,
        detail: 'Hermes must be fully provisioned during image build; provider routing remains upstream-specific. Use the non-secret model-proxy binding and environment variables.',
      }
    }
    if (normalized === 'zcode') {
      return {
        status: 'unsupported', agentKind: normalized,
        detail: 'zcode-acp is only a bridge and requires an external ZCode runtime plus ZCode credentials; it is not a standalone model-proxy sandbox agent',
      }
    }
    return {
      status: 'unsupported', agentKind: normalized,
      detail: 'no managed provider config writer for this agent kind',
    }
  } catch (error) {
    return {
      status: 'failed', agentKind: normalized,
      detail: error instanceof Error ? error.message : String(error),
    }
  }
}
