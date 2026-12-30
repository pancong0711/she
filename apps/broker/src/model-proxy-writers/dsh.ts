/** DeepSeek Harness (dsh) cordis.patch.yml writer for model-proxy routes. */

import { join } from 'node:path'
import type { SandboxModelProxyAgentConfigView } from '@she/protocol'
import { isMap, isSeq, parseDocument } from 'yaml'
import { readConfigText, writeConfigText } from './config-io.js'
import type { JsonRecord, ModelProxyWriterContext, ResolvedAgentModelRoute } from './types.js'

interface DshPatchMerge {
  readonly text: string
  readonly addedDefaultModel: boolean
  readonly preservedDefaultModel?: string
  /** User-owned ACP plugin default preserved in the acp profile patch. */
  readonly preservedAcpDefaultModel?: string
}

interface DshPatchMergeOptions {
  /**
   * The ACP profile's `acp` plugin config carries its own provider/model
   * defaults, which take precedence over `agent-default-model` for
   * `session/new`. Patch that row too so sessions created without an explicit
   * SHE model never fall back to the sandbox-native DeepSeek provider.
   */
  readonly manageAcpDefaults?: boolean
  /** Resolved default provider key (defaultRouteId, else routes[0]). */
  readonly defaultProviderKey?: string
  /** Resolved default model id (defaultModelId, else the default route's first model). */
  readonly defaultModel?: string
}

function isManagedDshProvider(value: unknown): value is string {
  return typeof value === 'string' && (value === 'she-proxy' || value.startsWith('she-proxy-'))
}

// dsh 0.3.0 recognizes these reasoning-effort keys. An empty map or a map
// containing only `off` marks the model invalid in dsh's native catalog, so
// only emit the field when at least one non-`off` supported effort exists.
const DSH_REASONING_EFFORTS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

function dshReasoningEfforts(efforts: readonly string[] | undefined): JsonRecord | undefined {
  if (efforts === undefined || efforts.length === 0) return undefined
  const supported = [...new Set(efforts)].filter(effort => DSH_REASONING_EFFORTS.has(effort))
  if (supported.length === 0 || !supported.some(effort => effort !== 'off')) return undefined
  return Object.fromEntries(supported.map(effort => [effort, effort]))
}

function dshProvider(
  endpoint: string,
  models: readonly string[],
  displayName: string,
  metadata?: readonly { readonly id: string; readonly name?: string; readonly efforts?: readonly string[] }[],
): JsonRecord {
  return {
    displayName,
    apiKeyEnv: 'SHE_MODEL_PROXY_API_KEY',
    api: 'openai-completions',
    baseURL: endpoint,
    // Many OpenAI-compatible gateways reject the `developer` role and
    // `max_completion_tokens`. These are safe defaults for the managed route;
    // the upstream model proxy preserves the payload except for narrow
    // OpenAI text-compatibility normalization (see packages/model-proxy).
    compat: {
      supportsDeveloperRole: false,
      maxTokensField: 'max_tokens',
    },
    models: models.map(model => {
      const meta = metadata?.find(item => item.id === model)
      const reasoningEfforts = dshReasoningEfforts(meta?.efforts)
      return {
        id: model,
        name: meta?.name ?? model,
        ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
      }
    }),
  }
}

/**
 * Merge SHE's dsh headless overlay into an existing `cordis.patch.yml`.
 *
 * The dsh patch format is an ordered YAML list of plugin configs. A top-level
 * entry replaces the same plugin id from lower layers, so editing the user's
 * file in place is the only safe way to add `llm-pi-ai.providers.she-proxy`
 * without replacing their other providers. We touch exactly:
 *
 * - `llm-pi-ai.config.providers.she-proxy`;
 * - a missing `agent-default-model` entry, or an existing entry that already
 *   selects `she-proxy`;
 * - for the ACP profile only, the `acp` plugin's own provider/model defaults
 *   (which override `agent-default-model` during `session/new`).
 *
 * Every other plugin, provider, field and YAML comment is preserved. Malformed
 * YAML or unexpected structures are left untouched and reported as preserved.
 */
function mergeDshPatch(
  source: string,
  routes: readonly ResolvedAgentModelRoute[],
  options: DshPatchMergeOptions = {},
): DshPatchMerge {
  // yaml's parsed-node generics are intentionally broader than the narrow
  // subset we manipulate; keep the AST dynamic and verify the serialized
  // output below.
  const doc: any = parseDocument(source)
  if (doc.errors.length > 0) throw new Error(doc.errors[0]?.message ?? 'invalid YAML')
  let root: any = doc.contents
  if (root === null) {
    doc.contents = doc.createNode([])
    root = doc.contents
  }
  if (!isSeq(root)) throw new Error('dsh patch root must be a YAML list')
  const entries: any[] = root.items
  const findEntries = (id: string): number[] => entries.flatMap((item: any, index: number) => (
    isMap(item) && item.get('id') === id ? [index] : []
  ))
  const llmIndexes = findEntries('llm-pi-ai')
  if (llmIndexes.length > 1) throw new Error('dsh patch contains duplicate llm-pi-ai entries')
  let llmIndex = llmIndexes[0]
  if (llmIndex === undefined) {
    root.add(doc.createNode({
      id: 'llm-pi-ai',
      config: { providers: {} },
    }))
    llmIndex = entries.length - 1
  } else {
    const entry = entries[llmIndex]
    if (!isMap(entry)) throw new Error('dsh llm-pi-ai entry must be a YAML mapping')
    const config = entry.get('config', true)
    if (config !== null && config !== undefined && !isMap(config)) {
      throw new Error('dsh llm-pi-ai.config must be a YAML mapping')
    }
    const providers = isMap(config) ? config.get('providers', true) : undefined
    if (providers !== null && providers !== undefined && !isMap(providers)) {
      throw new Error('dsh llm-pi-ai.config.providers must be a YAML mapping')
    }
  }
  // Remove stale SHE-managed providers before writing the current route set.
  const existingProviders = doc.getIn([llmIndex, 'config', 'providers'], true)
  if (isMap(existingProviders)) {
    for (const pair of [...existingProviders.items]) {
      const name = String(pair.key)
      if ((name === 'she-proxy' || name.startsWith('she-proxy-')) && !routes.some(route => route.providerKey === name)) {
        existingProviders.delete(pair.key)
      }
    }
  }
  for (const route of routes) {
    doc.setIn(
      [llmIndex, 'config', 'providers', route.providerKey],
      dshProvider(route.endpoint, route.models, route.displayName, route.modelMetadata),
    )
  }

  const defaultProviderKey = options.defaultProviderKey ?? routes[0]!.providerKey
  const defaultModel = options.defaultModel ?? routes[0]!.models[0]!
  const defaultIndexes = findEntries('agent-default-model')
  if (defaultIndexes.length > 1) throw new Error('dsh patch contains duplicate agent-default-model entries')
  let defaultIndex = defaultIndexes[0]
  let addedDefaultModel = false
  let preservedDefaultModel: string | undefined
  if (defaultIndex === undefined) {
    root.add(doc.createNode({
      id: 'agent-default-model',
      config: { provider: defaultProviderKey, model: defaultModel },
    }))
    addedDefaultModel = true
  } else {
    const entry = entries[defaultIndex]
    if (!isMap(entry)) throw new Error('dsh agent-default-model entry must be a YAML mapping')
    const config = entry.get('config', true)
    if (config !== null && config !== undefined && !isMap(config)) {
      throw new Error('dsh agent-default-model.config must be a YAML mapping')
    }
    const providerValue: unknown = isMap(config) ? config.get('provider') : undefined
    const modelValue: unknown = isMap(config) ? config.get('model') : undefined
    const managed = isManagedDshProvider(providerValue)
    if (typeof providerValue === 'string' && providerValue.trim() !== '' && !managed) {
      preservedDefaultModel = `${providerValue}/${String(modelValue ?? '?')}`
    } else if (managed && (providerValue !== defaultProviderKey || modelValue !== defaultModel)) {
      doc.setIn([defaultIndex, 'config', 'provider'], defaultProviderKey)
      doc.setIn([defaultIndex, 'config', 'model'], defaultModel)
    } else if (providerValue === undefined || providerValue === null) {
      doc.setIn([defaultIndex, 'config', 'provider'], defaultProviderKey)
      doc.setIn([defaultIndex, 'config', 'model'], defaultModel)
    }
  }

  let preservedAcpDefaultModel: string | undefined
  if (options.manageAcpDefaults === true) {
    const acpIndexes = findEntries('acp')
    if (acpIndexes.length > 1) throw new Error('dsh patch contains duplicate acp entries')
    const acpIndex = acpIndexes[0]
    if (acpIndex === undefined) {
      root.add(doc.createNode({
        id: 'acp',
        config: { provider: defaultProviderKey, model: defaultModel },
      }))
    } else {
      const entry = entries[acpIndex]
      if (!isMap(entry)) throw new Error('dsh acp entry must be a YAML mapping')
      const config = entry.get('config', true)
      if (config !== null && config !== undefined && !isMap(config)) {
        throw new Error('dsh acp.config must be a YAML mapping')
      }
      const providerValue: unknown = isMap(config) ? config.get('provider') : undefined
      const modelValue: unknown = isMap(config) ? config.get('model') : undefined
      if (typeof providerValue === 'string' && providerValue.trim() !== '' && !isManagedDshProvider(providerValue)) {
        preservedAcpDefaultModel = `${providerValue}/${String(modelValue ?? '?')}`
      } else if (isMap(config)) {
        doc.setIn([acpIndex, 'config', 'provider'], defaultProviderKey)
        doc.setIn([acpIndex, 'config', 'model'], defaultModel)
      } else {
        entry.set('config', doc.createNode({ provider: defaultProviderKey, model: defaultModel }))
      }
    }
  }

  const text = doc.toString()
  const verification = parseDocument(text)
  if (verification.errors.length > 0) throw new Error('generated dsh patch failed YAML verification')
  return {
    text,
    addedDefaultModel,
    ...(preservedDefaultModel === undefined ? {} : { preservedDefaultModel }),
    ...(preservedAcpDefaultModel === undefined ? {} : { preservedAcpDefaultModel }),
  }
}

/** Remove SHE-owned provider/default model entries from a dsh patch list. */
export function cleanupDshPatchText(source: string): string {
  if (source.trim() === '') return ''
  const doc: any = parseDocument(source)
  if (doc.errors.length > 0) throw new Error(doc.errors[0]?.message ?? 'invalid YAML')
  const root: any = doc.contents
  if (root === null || root === undefined) return ''
  if (!isSeq(root)) throw new Error('dsh patch root must be a YAML list')
  const removedEntries = new Set<number>()
  for (let index = 0; index < root.items.length; index += 1) {
    const entry = root.items[index]
    if (!isMap(entry)) continue
    const id = entry.get('id')
    const config = entry.get('config', true)
    let changed = false
    if (id === 'llm-pi-ai' && isMap(config)) {
      const providers = config.get('providers', true)
      if (isMap(providers)) {
        for (const pair of [...providers.items]) {
          const key = String(pair.key)
          if (key === 'she-proxy' || key.startsWith('she-proxy-')) {
            providers.delete(pair.key)
            changed = true
          }
        }
        if (changed && providers.items.length === 0) config.delete('providers')
      }
    }
    if ((id === 'agent-default-model' || id === 'acp') && isMap(config)) {
      const provider = config.get('provider')
      if (isManagedDshProvider(provider)) {
        config.delete('provider')
        config.delete('model')
        changed = true
      }
    }
    if (!changed) continue
    if (isMap(config) && config.items.length === 0) entry.delete('config')
    // An entry left with only its plugin id carries no user data and may have
    // been created entirely by SHE during proxy-family entry.
    if (entry.items.length === 1 && entry.has('id')) removedEntries.add(index)
  }
  for (const index of [...removedEntries].sort((left, right) => right - left)) {
    root.items.splice(index, 1)
  }
  if (root.items.length === 0) return ''
  const text = doc.toString()
  if (parseDocument(text).errors.length > 0) throw new Error('generated dsh cleanup failed YAML verification')
  return text.trim() === '[]' ? '' : text
}

export async function configureDsh(context: ModelProxyWriterContext): Promise<SandboxModelProxyAgentConfigView> {
  const input = context.input
  // dsh one-shot uses the headless profile and the SHE ACP sidecar uses the
  // acp profile (the minimal-face sidecar variant is the acp profile plus a
  // --patch overlay, so it reads the same acp profile patch). Write the same
  // managed provider patch to both so a sandbox can move between command and
  // ACP runtimes without exposing provider secrets. The legacy dsh-web profile
  // is intentionally no longer managed.
  const profiles = ['headless', 'acp'] as const
  const paths = profiles.map(profile => join(input.homeRoot, '.dsh', 'profiles', profile, 'cordis.patch.yml'))
  const current: { readonly exists: boolean; readonly text?: string }[] = []
  try {
    for (const path of paths) current.push(await readConfigText(path))
  } catch (error) {
    return {
      status: 'preserved', agentKind: 'dsh', path: paths[0]!,
      detail: `${error instanceof Error ? error.message : String(error)}; existing patch was not modified`,
    }
  }
  try {
    const merged = current.map((item, index) => mergeDshPatch(item.text ?? '', context.routes, {
      manageAcpDefaults: profiles[index] === 'acp',
      defaultProviderKey: context.defaultRoute.providerKey,
      defaultModel: context.defaultModel,
    }))
    for (const [index, item] of merged.entries()) {
      const header = current[index]!.exists
        ? ''
        : '# Managed by SHE. Only provider keys she-proxy and she-proxy-* are owned by SHE; other providers are preserved.\n'
      await writeConfigText(paths[index]!, `${header}${item.text}`)
    }
    const preservedDefault = merged.find(item => item.preservedDefaultModel !== undefined)?.preservedDefaultModel
    const preservedAcpDefault = merged.find(item => item.preservedAcpDefaultModel !== undefined)?.preservedAcpDefaultModel
    const notes = [
      ...(preservedDefault === undefined ? [] : [`existing default model ${preservedDefault} preserved`]),
      ...(preservedAcpDefault === undefined ? [] : [`existing ACP default model ${preservedAcpDefault} preserved`]),
    ]
    return {
      status: current.some(item => item.exists) ? 'merged' : 'configured',
      agentKind: 'dsh',
      path: paths[0]!,
      detail: notes.length === 0
        ? `managed llm-pi-ai provider(s) ${context.routes.map(route => route.providerKey).join(', ')} and default model are configured for profiles: ${profiles.join(', ')}`
        : `managed llm-pi-ai provider(s) ${context.routes.map(route => route.providerKey).join(', ')} were merged for profiles: ${profiles.join(', ')}; ${notes.join('; ')}`,
    }
  } catch (error) {
    return {
      status: 'preserved', agentKind: 'dsh', path: paths[0]!,
      detail: `${error instanceof Error ? error.message : String(error)}; existing patch was not modified`,
    }
  }
}

/** Writes a provider config when SHE knows the agent's native config format. */
