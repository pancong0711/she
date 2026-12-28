/** OpenAI Codex config.toml + model_catalog_json writer for the SHE Responses API model proxy. */

import { join } from 'node:path'
import type { SandboxModelProxyAgentConfigView } from '@she/protocol'
import { readConfigText, writeConfigText } from './config-io.js'
import { agentModelProxyProtocolsAllow } from '../model-proxy-protocol.js'
import { CODEX_COMPACT_SHE_INSTRUCTIONS, CODEX_OPENAI_BASE_INSTRUCTIONS } from './codex-model-template.js'
import type { ModelProxyWriterContext, ResolvedAgentModelRoute } from './types.js'

/** Fixed sandbox path referenced by the managed config.toml. */
export const CODEX_MODEL_CATALOG_CONTAINER_PATH = '/home/agent/.codex/she-model-catalog.json'

function tomlString(value: string): string {
  return JSON.stringify(value)
}

function managedProviderKey(value: string): boolean {
  return value === 'she-proxy' || value.startsWith('she-proxy-')
}

function isManagedCodexTable(header: string): boolean {
  const match = /^\[\s*model_providers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([^\s\]]+))\s*\]$/.exec(header)
  if (match === null) return false
  const key = match[1] ?? match[2] ?? match[3] ?? ''
  return managedProviderKey(key)
}

function stripManagedCodexTables(source: string): string {
  const lines = source.split(/\r?\n/)
  const out: string[] = []
  let skipping = false
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      skipping = isManagedCodexTable(trimmed)
      if (!skipping) out.push(line)
      continue
    }
    if (!skipping) out.push(line)
  }
  return out.join('\n')
}

interface TopLevelTomlValue {
  readonly index: number
  readonly value?: string
}

function findTopLevelValue(lines: readonly string[], key: string): TopLevelTomlValue | undefined {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (line.trim().startsWith('[')) break
    const match = new RegExp(`^\\s*${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s#]+))`).exec(line)
    if (match === null) continue
    return { index, value: match[1] ?? match[2] ?? match[3] ?? '' }
  }
  return undefined
}

function setTopLevelValue(lines: string[], key: string, value: string): string[] {
  const current = findTopLevelValue(lines, key)
  const replacement = `${key} = ${tomlString(value)}`
  if (current !== undefined) {
    lines[current.index] = replacement
    return lines
  }
  const firstTable = lines.findIndex(line => line.trim().startsWith('['))
  if (firstTable < 0) {
    lines.push(replacement)
    return lines
  }
  lines.splice(firstTable, 0, replacement)
  return lines
}

function uniqueEfforts(values: readonly string[] | undefined): readonly string[] {
  return [...new Set((values ?? []).map(value => value.trim()).filter(value => value !== ''))]
}

/**
 * Only OpenAI-native Responses routes may receive the official OpenAI base
 * instructions. Chat-only adaptation routes and third-party providers get the
 * compact, model-agnostic SHE template.
 */
function isOpenAiNativeResponsesRoute(route: ResolvedAgentModelRoute): boolean {
  const provider = route.provider.trim().toLowerCase()
  const isOpenAiProvider = provider === 'openai'
    || provider === 'azure'
    || provider === 'azure-openai'
  const supportsNativeResponses = route.apiProtocols === undefined
    || route.apiProtocols.includes('openai-responses')
  return isOpenAiProvider && supportsNativeResponses
}

function codexBaseInstructionsFor(route: ResolvedAgentModelRoute): string {
  return isOpenAiNativeResponsesRoute(route)
    ? CODEX_OPENAI_BASE_INSTRUCTIONS
    : CODEX_COMPACT_SHE_INSTRUCTIONS
}

/** Build Codex's model_catalog_json for every allowed model on one route. */
export function buildCodexModelCatalogText(route: ResolvedAgentModelRoute): string {
  const metadata = new Map((route.modelMetadata ?? []).map(item => [item.id, item]))
  const baseInstructions = codexBaseInstructionsFor(route)
  const models = route.models.map((model, index) => {
    const entry = metadata.get(model)
    const efforts = uniqueEfforts(entry?.efforts)
    const supported = efforts.map(effort => ({ effort, description: '' }))
    const defaultEffort = supported.length === 0
      ? null
      : efforts.includes('medium') ? 'medium' : efforts[0]!
    return {
      slug: model,
      display_name: entry?.name?.trim() || model,
      description: `Managed by SHE model proxy (${route.providerKey})`,
      default_reasoning_level: defaultEffort,
      supported_reasoning_levels: supported,
      shell_type: 'unified_exec',
      visibility: 'list',
      supported_in_api: true,
      priority: index + 1,
      additional_speed_tiers: [],
      service_tiers: [],
      availability_nux: null,
      upgrade: null,
      base_instructions: baseInstructions,
      model_messages: null,
      include_skills_usage_instructions: false,
      include_plugin_usage_instructions: false,
      include_apps_usage_instructions: false,
      default_reasoning_summary: 'auto',
      support_verbosity: false,
      default_verbosity: null,
      apply_patch_tool_type: null,
      web_search_tool_type: 'text',
      truncation_policy: { mode: 'bytes', limit: 10_000 },
      supports_image_detail_original: false,
      context_window: 128_000,
      max_context_window: 128_000,
      comp_hash: null,
      effective_context_window_percent: 95,
      experimental_supported_tools: [],
      input_modalities: ['text', 'image'],
      supports_search_tool: false,
      supports_experimental_context: false,
      use_responses_lite: false,
      supports_reasoning_effort_updates: supported.length > 0,
      node_repl_auto_review_required: false,
      node_repl_disabled: false,
    }
  })
  return `${JSON.stringify({ models }, null, 2)}\n`
}

interface MergedCodexConfig {
  readonly text: string
  readonly managed: boolean
  readonly preservedModelProvider?: string
  readonly preservedModel?: string
}

export function mergeCodexConfigText(
  source: string,
  route: ResolvedAgentModelRoute,
): MergedCodexConfig {
  const firstModel = route.models[0]
  if (firstModel === undefined || firstModel.trim() === '') throw new Error('Codex model-proxy route requires at least one allowed model')
  const cleaned = stripManagedCodexTables(source)
  const lines = cleaned.split(/\r?\n/)
  const currentProvider = findTopLevelValue(lines, 'model_provider')
  const preserveProvider = currentProvider?.value !== undefined
    && currentProvider.value.trim() !== ''
    && !managedProviderKey(currentProvider.value.trim())
  let preservedModelProvider: string | undefined
  let preservedModel: string | undefined
  if (preserveProvider) {
    // A user-selected non-SHE provider is kept intact; the managed provider
    // table and catalog remain available for a later explicit switch.
    preservedModelProvider = currentProvider?.value?.trim()
    preservedModel = findTopLevelValue(lines, 'model')?.value?.trim() || undefined
  } else {
    setTopLevelValue(lines, 'model_provider', route.providerKey)
    setTopLevelValue(lines, 'model', firstModel)
    setTopLevelValue(lines, 'model_catalog_json', CODEX_MODEL_CATALOG_CONTAINER_PATH)
    // Codex's default "agent" mode uses an internal guardian model when this is
    // unset; point it at the configured provider model so external providers can
    // complete built-in tool approvals instead of failing on gpt-5.6-luna.
    setTopLevelValue(lines, 'review_model', firstModel)
  }
  const top = lines.join('\n').replace(/\s+$/, '')
  const provider = [
    `[model_providers.${route.providerKey}]`,
    'name = "SHE Model Proxy"',
    `base_url = ${tomlString(route.endpoint)}`,
    'env_key = "SHE_MODEL_PROXY_API_KEY"',
    'wire_api = "responses"',
  ].join('\n')
  return {
    text: top === '' ? `${provider}\n` : `${top}\n\n${provider}\n`,
    managed: !preserveProvider,
    ...(preservedModelProvider === undefined ? {} : { preservedModelProvider }),
    ...(preservedModel === undefined ? {} : { preservedModel }),
  }
}

/** Remove SHE-managed Codex provider tables and managed top-level selectors. */
export function cleanupCodexConfigText(source: string, managedModels: ReadonlySet<string>): string {
  let lines = stripManagedCodexTables(source).split(/\r?\n/)
  const provider = findTopLevelValue(lines, 'model_provider')
  const providerManaged = provider?.value !== undefined && managedProviderKey(provider.value.trim())
  const remove = new Set<number>()
  if (provider !== undefined && providerManaged) remove.add(provider.index)
  for (const key of ['model_catalog_json', 'model', 'review_model'] as const) {
    const current = findTopLevelValue(lines, key)
    if (current === undefined) continue
    const value = current.value?.trim() ?? ''
    const shouldRemove = key === 'model_catalog_json'
      ? value === CODEX_MODEL_CATALOG_CONTAINER_PATH || value.includes('she-model-catalog.json') || providerManaged
      : providerManaged || managedModels.has(value)
    if (shouldRemove) remove.add(current.index)
  }
  lines = lines.filter((_line, index) => !remove.has(index))
  const text = lines.join('\n').replace(/\s+$/, '')
  return text === '' ? '' : `${text}\n`
}

export async function configureCodex(context: ModelProxyWriterContext): Promise<SandboxModelProxyAgentConfigView> {
  const path = join(context.input.homeRoot, '.codex', 'config.toml')
  const catalogPath = join(context.input.homeRoot, '.codex', 'she-model-catalog.json')
  let current: { readonly exists: boolean; readonly text?: string }
  try {
    current = await readConfigText(path)
  } catch (error) {
    return {
      status: 'preserved',
      agentKind: 'codex',
      path,
      detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
    }
  }
  if (context.routes.length !== 1) {
    return {
      status: 'preserved',
      agentKind: 'codex',
      path,
      detail: 'Codex config.toml has a single top-level model_provider; multiple model-proxy routes require separate sandboxes; existing config was not modified',
    }
  }
  const route = context.routes[0]!
  if (!agentModelProxyProtocolsAllow('codex', route.apiProtocols)) {
    return {
      status: 'failed',
      agentKind: 'codex',
      path,
      detail: `Codex requires OpenAI Responses or a Chat Completions route the host proxy can adapt; route "${route.id}" declares ${(route.apiProtocols ?? []).join(', ')}; existing config was not modified`,
    }
  }
  let merged: MergedCodexConfig
  try {
    merged = mergeCodexConfigText(current.text ?? '', route)
    await writeConfigText(catalogPath, buildCodexModelCatalogText(route))
  } catch (error) {
    return {
      status: 'preserved',
      agentKind: 'codex',
      path,
      detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
    }
  }
  await writeConfigText(path, merged.text)
  const preserved = merged.preservedModelProvider === undefined
    ? undefined
    : `existing model_provider ${merged.preservedModelProvider}${merged.preservedModel === undefined ? '' : ` and model ${merged.preservedModel}`} preserved`
  return {
    status: current.exists ? 'merged' : 'configured',
    agentKind: 'codex',
    path,
    detail: preserved === undefined
      ? `Codex model_providers.${route.providerKey} uses wire_api=responses with env_key=SHE_MODEL_PROXY_API_KEY; ${String(route.models.length)} model(s), review_model and managed model catalog configured`
      : `managed Codex model_providers.${route.providerKey} and model catalog added; ${preserved}`,
  }
}
