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
import { readJsonConfig, readConfigText, writeConfigText, writeJsonConfig } from './model-proxy-writers/config-io.js'
import { cleanupOpenCodeConfigText } from './model-proxy-writers/opencode.js'
import { cleanupQwenConfig } from './model-proxy-writers/qwen.js'
import { cleanupKimiConfigText } from './model-proxy-writers/kimi.js'
import { cleanupMcodeConfigText } from './model-proxy-writers/mcode.js'
import { cleanupPiConfig } from './model-proxy-writers/pi.js'
import { cleanupDshPatchText } from './model-proxy-writers/dsh.js'
import { cleanupClaudeConfig } from './model-proxy-writers/claude-code.js'
import { cleanupCodexConfigText } from './model-proxy-writers/codex.js'
import { modelProxyRoutesOf } from './sandbox-model-proxy.js'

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
      displayName: single ? 'SHE model proxy' : `SHE model proxy · ${id}`,
    }
  }).filter(route => route.models.length > 0)
}

function selectDefaultRouteAndModel(
  routes: readonly ResolvedAgentModelRoute[],
  input: AgentModelProxyConfigInput,
): { readonly defaultRoute: ResolvedAgentModelRoute; readonly defaultModel: string } {
  const defaultRoute = (input.defaultRouteId === undefined
    ? undefined
    : routes.find(route => route.id === input.defaultRouteId)) ?? routes[0]!
  const defaultModel = input.defaultModelId !== undefined && defaultRoute.models.includes(input.defaultModelId)
    ? input.defaultModelId
    : defaultRoute.models[0]!
  return { defaultRoute, defaultModel }
}

/**
 * Stable signature for the provider/model set exposed to an Agent. A change in
 * this signature can invalidate persisted native sessions because their
 * provider key or selected model may have disappeared.
 */
export function agentModelProxySessionSignature(input: AgentModelProxyConfigInput): string {
  return JSON.stringify(resolveAgentModelRoutes(input)
    .map(route => ({
      providerKey: route.providerKey,
      models: [...route.models].sort(),
    }))
    .sort((left, right) => left.providerKey.localeCompare(right.providerKey)))
}

/** Stable signature for the managed config contents written by native writers. */
export function agentModelProxyConfigSignature(input: AgentModelProxyConfigInput): string {
  const routes = resolveAgentModelRoutes(input)
  if (routes.length === 0) return '[]'
  const { defaultRoute, defaultModel } = selectDefaultRouteAndModel(routes, input)
  return JSON.stringify({
    defaultProviderKey: defaultRoute.providerKey,
    defaultModel,
    providers: routes.map(route => ({
      providerKey: route.providerKey,
      endpoint: route.endpoint,
      models: route.models.map(model => {
        const metadata = route.modelMetadata?.find(item => item.id === model)
        return {
          id: model,
          name: metadata?.name ?? model,
          efforts: metadata?.efforts ?? [],
        }
      }),
    })),
  })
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
  const { defaultRoute, defaultModel } = selectDefaultRouteAndModel(routes, input)
  const context: ModelProxyWriterContext = {
    input,
    routes,
    defaultRoute,
    defaultModel,
    primaryEndpoint: defaultRoute.endpoint,
    primaryModels: defaultRoute.models,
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


export interface AgentModelProxyCleanupInput {
  readonly homeRoot: string
  readonly agentKind: string
  /** Source proxy routes used to identify managed model names. */
  readonly modelProxy?: import('@she/protocol').SandboxModelProxySpec
}

async function cleanupTextConfig(
  path: string,
  transform: (source: string) => string,
): Promise<'cleaned' | 'preserved' | 'missing'> {
  const current = await readConfigText(path).catch(() => undefined)
  if (current === undefined) return 'preserved'
  if (!current.exists) return 'missing'
  let next: string
  try {
    next = transform(current.text ?? '')
  } catch {
    return 'preserved'
  }
  if (next.trim() === '') {
    await rm(path, { force: true })
    return 'cleaned'
  }
  await writeConfigText(path, next.endsWith('\n') ? next : `${next}\n`)
  return 'cleaned'
}

async function cleanupJsonConfig(
  path: string,
  transform: (value: Record<string, unknown>) => Record<string, unknown>,
): Promise<'cleaned' | 'preserved' | 'missing'> {
  const current = await readJsonConfig(path).catch(() => undefined)
  if (current === undefined) return 'preserved'
  if (!current.exists) return 'missing'
  const next = transform(current.value ?? {})
  await writeJsonConfig(path, next)
  return 'cleaned'
}

/**
 * Remove SHE-managed provider routing from a sandbox home when it leaves the
 * credential-proxy network family. Only SHE-owned provider keys/blocks and
 * the managed binding file are touched; unrelated user settings are preserved.
 */
export async function cleanupAgentForModelProxy(
  input: AgentModelProxyCleanupInput,
): Promise<SandboxModelProxyAgentConfigView> {
  const agentKind = normalizeAgentKind(input.agentKind.trim().toLowerCase())
  const managedModels = new Set(
    modelProxyRoutesOf(input.modelProxy).flatMap(route => route.allowedModels ?? []),
  )
  const home = input.homeRoot
  await rm(join(home, '.config', 'she', 'model-proxy.json'), { force: true })
  const cleaned: string[] = []
  const preserved: string[] = []
  let primaryPath: string | undefined
  const apply = async (
    path: string,
    action: () => Promise<'cleaned' | 'preserved' | 'missing'>,
  ): Promise<void> => {
    primaryPath ??= path
    const result = await action()
    if (result === 'cleaned') cleaned.push(path)
    else if (result === 'preserved') preserved.push(path)
  }
  try {
    if (agentKind === 'opencode') {
      const path = join(home, '.config', 'opencode', 'opencode.jsonc')
      await apply(path, () => cleanupTextConfig(path, cleanupOpenCodeConfigText))
    } else if (agentKind === 'qwen') {
      const path = join(home, '.qwen', 'settings.json')
      await apply(path, () => cleanupJsonConfig(path, value => cleanupQwenConfig(value, managedModels)))
    } else if (agentKind === 'kimi') {
      const path = join(home, '.kimi-code', 'config.toml')
      await apply(path, () => cleanupTextConfig(path, cleanupKimiConfigText))
    } else if (agentKind === 'mcode') {
      const path = join(home, '.minimax', 'config.yaml')
      await apply(path, () => cleanupTextConfig(path, cleanupMcodeConfigText))
    } else if (agentKind === 'pi') {
      const path = join(home, '.pi', 'agent', 'models.json')
      await apply(path, () => cleanupJsonConfig(path, cleanupPiConfig))
    } else if (agentKind === 'dsh') {
      for (const profile of ['headless', 'acp'] as const) {
        const path = join(home, '.dsh', 'profiles', profile, 'cordis.patch.yml')
        await apply(path, () => cleanupTextConfig(path, cleanupDshPatchText))
      }
    } else if (agentKind === 'claude-code') {
      const path = join(home, '.claude', 'settings.json')
      await apply(path, () => cleanupJsonConfig(path, value => cleanupClaudeConfig(value, managedModels)))
    } else if (agentKind === 'codex') {
      const path = join(home, '.codex', 'config.toml')
      await apply(path, () => cleanupTextConfig(path, source => cleanupCodexConfigText(source, managedModels)))
      await rm(join(home, '.codex', 'she-model-catalog.json'), { force: true })
    }
  } catch (error) {
    return {
      status: 'failed',
      agentKind,
      ...(primaryPath === undefined ? {} : { path: primaryPath }),
      detail: `managed model-proxy config cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  return {
    status: 'preserved',
    agentKind,
    ...(primaryPath === undefined ? {} : { path: primaryPath }),
    detail: cleaned.length === 0
      ? (preserved.length === 0
          ? 'no known managed Agent config was present; provider routing was removed'
          : `managed config at ${preserved.join(', ')} could not be parsed and was preserved`)
      : `removed SHE-managed provider routing from ${cleaned.join(', ')}`,
  }
}
