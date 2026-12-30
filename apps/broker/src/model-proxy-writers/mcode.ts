/** MiniMax Code (MCode) config.yaml writer for multiple custom_provider routes. */

import { join } from 'node:path'
import type { SandboxModelProxyAgentConfigView } from '@she/protocol'
import { isMap, parseDocument } from 'yaml'
import { readConfigText, writeConfigText } from './config-io.js'
export { mergeMcodeDelegationDisabledText } from '@she/agent-config/mcode-delegation-policy'
import type { JsonRecord, ModelProxyWriterContext, ResolvedAgentModelRoute } from './types.js'

function mcodeProviderKey(route: ResolvedAgentModelRoute, single: boolean): string {
  if (single) return 'she-model-proxy'
  const suffix = route.id.trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'route'
  return `she-model-proxy-${suffix}`
}

function isManagedMcodeProviderKey(key: string): boolean {
  return key === 'she-model-proxy' || key.startsWith('she-model-proxy-')
}

function upstreamHost(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === '') return undefined
  try {
    return new URL(value).hostname.toLowerCase()
  } catch {
    return undefined
  }
}

function isFirstPartyOpenAiHost(host: string | undefined): boolean {
  return host === 'api.openai.com' || host === 'api.openai.azure.com' || host?.endsWith('.openai.azure.com') === true
}

/**
 * MCode only sees SHE's sandbox-local model-proxy URL, so it cannot detect the
 * real upstream's OpenAI compatibility requirements. Its generic defaults emit
 * `store: false`, `max_completion_tokens`, developer roles and `strict` inside
 * tool schemas, which strict OpenAI-compatible gateways (for example Aliyun
 * DashScope compatible-mode) reject with HTTP 400. Configure MCode's per-model
 * compat hints unless the upstream is first-party OpenAI/Azure OpenAI.
 */
function mcodeModelCompat(route: ResolvedAgentModelRoute): JsonRecord | undefined {
  const host = upstreamHost(route.upstreamBaseUrl)
  const provider = route.provider.trim().toLowerCase()
  const firstPartyOpenAi = host === undefined
    ? provider === 'openai' || provider === 'azure' || provider === 'azure-openai'
    : isFirstPartyOpenAiHost(host)
  if (firstPartyOpenAi) return undefined
  return {
    supportsStore: false,
    supportsDeveloperRole: false,
    supportsReasoningEffort: false,
    supportsStrictMode: false,
    maxTokensField: 'max_tokens',
  }
}

function mcodeModelConfig(route: ResolvedAgentModelRoute): JsonRecord {
  const compat = mcodeModelCompat(route)
  // Do not guess reasoning/thinking/context metadata: MCode owns official
  // model defaults. Route metadata can be added after MCode config schema is
  // verified for a release.
  return compat === undefined ? {} : { compat }
}

function mcodeCustomProviderConfig(route: ResolvedAgentModelRoute, single: boolean): JsonRecord {
  return {
    name: single ? 'SHE Model Proxy' : `SHE Model Proxy (${route.id})`,
    kind: 'custom',
    enabled: true,
    api: 'openai-completions',
    options: {
      apiKey: '${SHE_MODEL_PROXY_API_KEY}',
      baseURL: route.endpoint,
      authMode: 'api-key',
    },
    models: Object.fromEntries(route.models.map(model => [model, mcodeModelConfig(route)])),
  }
}

export function mergeMcodeConfigText(
  source: string,
  routes: readonly ResolvedAgentModelRoute[],
  defaultRoute?: ResolvedAgentModelRoute,
  defaultModel?: string,
): {
  readonly text: string
  readonly preservedDefaultModel?: string
} {
  const doc: any = parseDocument(source.trim() === '' ? '{}\n' : source)
  if (doc.errors.length > 0) throw new Error(doc.errors[0]?.message ?? 'invalid YAML')
  let root: any = doc.contents
  if (root === null || root === undefined) {
    doc.contents = doc.createNode({})
    root = doc.contents
  }
  if (!isMap(root)) throw new Error('MCode config.yaml root must be a YAML mapping')
  const existingCustom = root.get('custom_provider', true)
  if (existingCustom !== null && existingCustom !== undefined && !isMap(existingCustom)) {
    throw new Error('MCode custom_provider must be a YAML mapping')
  }
  if (!isMap(existingCustom)) doc.set('custom_provider', doc.createNode({}))
  for (const pair of [...(doc.get('custom_provider')?.items ?? [])]) {
    const key = String(pair.key)
    if (isManagedMcodeProviderKey(key)) doc.deleteIn(['custom_provider', key])
  }
  const single = routes.length === 1
  const providerKeys: { readonly key: string; readonly route: ResolvedAgentModelRoute }[] = []
  for (const route of routes) {
    const key = mcodeProviderKey(route, single)
    providerKeys.push({ key, route })
    doc.setIn(['custom_provider', key], mcodeCustomProviderConfig(route, single))
  }
  const selected = defaultRoute === undefined
    ? providerKeys[0]!
    : providerKeys.find(item => item.route.id === defaultRoute.id) ?? providerKeys[0]!
  const desiredDefault = `custom_provider:${selected.key}/${defaultModel ?? selected.route.models[0]!}`
  const currentDefault = root.get('defaultModel')
  const currentText = typeof currentDefault === 'string' ? currentDefault.trim() : undefined
  let preservedDefaultModel: string | undefined
  if (currentText === undefined || currentText === '' || currentText.startsWith('minimax/') || currentText.startsWith('custom_provider:')) {
    doc.set('defaultModel', desiredDefault)
  } else {
    preservedDefaultModel = currentText
  }
  const text = doc.toString()
  const verification = parseDocument(text)
  if (verification.errors.length > 0) throw new Error('generated MCode config failed YAML verification')
  return {
    text,
    ...(preservedDefaultModel === undefined ? {} : { preservedDefaultModel }),
  }
}

/** Remove SHE-owned custom providers and managed defaultModel from MCode YAML. */
export function cleanupMcodeConfigText(source: string): string {
  if (source.trim() === '') return ''
  const doc: any = parseDocument(source)
  if (doc.errors.length > 0) throw new Error(doc.errors[0]?.message ?? 'invalid YAML')
  const root: any = doc.contents
  if (root === null || root === undefined) return ''
  if (!isMap(root)) throw new Error('MCode config.yaml root must be a YAML mapping')
  const custom = root.get('custom_provider', true)
  let changed = false
  if (isMap(custom)) {
    for (const pair of [...custom.items]) {
      if (isManagedMcodeProviderKey(String(pair.key))) {
        custom.delete(pair.key)
        changed = true
      }
    }
    if (changed && custom.items.length === 0) root.delete('custom_provider')
  }
  const currentDefault = root.get('defaultModel')
  if (typeof currentDefault === 'string' && currentDefault.startsWith('custom_provider:she-model-proxy')) {
    root.delete('defaultModel')
    changed = true
  }
  if (root.items.length === 0) return ''
  const text = doc.toString()
  if (parseDocument(text).errors.length > 0) throw new Error('generated MCode cleanup failed YAML verification')
  return text.trim() === '{}' ? '' : text
}

export async function configureMcode(context: ModelProxyWriterContext): Promise<SandboxModelProxyAgentConfigView> {
  const path = join(context.input.homeRoot, '.minimax', 'config.yaml')
  let current: { readonly exists: boolean; readonly text?: string }
  try {
    current = await readConfigText(path)
  } catch (error) {
    return {
      status: 'preserved', agentKind: 'mcode', path,
      detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
    }
  }
  try {
    const merged = mergeMcodeConfigText(current.text ?? '', context.routes, context.defaultRoute, context.defaultModel)
    await writeConfigText(path, merged.text)
    return {
      status: current.exists ? 'merged' : 'configured',
      agentKind: 'mcode',
      path,
      detail: merged.preservedDefaultModel === undefined
        ? `managed custom_provider(s) ${context.routes.length === 1 ? 'she-model-proxy' : 'she-model-proxy-*'} and defaultModel configured; other providers preserved`
        : `custom_provider route(s) merged; existing defaultModel ${merged.preservedDefaultModel} preserved`,
    }
  } catch (error) {
    return {
      status: 'preserved',
      agentKind: 'mcode',
      path,
      detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
    }
  }
}
