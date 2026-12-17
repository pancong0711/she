/** MiniMax Code (MCode) config.yaml writer for multiple custom_provider routes. */

import { join } from 'node:path'
import type { SandboxModelProxyAgentConfigView } from '@she/protocol'
import { isMap, parseDocument } from 'yaml'
import { readConfigText, writeConfigText } from './config-io.js'
import type { JsonRecord, ModelProxyWriterContext, ResolvedAgentModelRoute } from './types.js'

function mcodeProviderKey(route: ResolvedAgentModelRoute, single: boolean): string {
  if (single) return 'she-model-proxy'
  const suffix = route.id.trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'route'
  return `she-model-proxy-${suffix}`
}

function isManagedMcodeProviderKey(key: string): boolean {
  return key === 'she-model-proxy' || key.startsWith('she-model-proxy-')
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
    // Do not guess reasoning/thinking/context metadata: MCode owns official
    // model defaults. Route metadata can be added after MCode config schema is
    // verified for a release.
    models: Object.fromEntries(route.models.map(model => [model, {}])),
  }
}

export function mergeMcodeConfigText(source: string, routes: readonly ResolvedAgentModelRoute[]): {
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
  const first = providerKeys[0]!
  const desiredDefault = `custom_provider:${first.key}/${first.route.models[0]!}`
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
    const merged = mergeMcodeConfigText(current.text ?? '', context.routes)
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

/**
 * Reserved helper for the future `mcode-acp-no-subagent` recipe (KM-6).
 * Writes `agents.default.features.delegation: false` into MCode config.yaml.
 * Not called by default until a real `mcode acp` probe verifies the behavior.
 */
export function mergeMcodeDelegationDisabledText(source: string): string {
  const doc: any = parseDocument(source.trim() === '' ? '{}\n' : source)
  if (doc.errors.length > 0) throw new Error(doc.errors[0]?.message ?? 'invalid YAML')
  let root: any = doc.contents
  if (root === null || root === undefined) {
    doc.contents = doc.createNode({})
    root = doc.contents
  }
  if (!isMap(root)) throw new Error('MCode config.yaml root must be a YAML mapping')
  doc.setIn(['agents', 'default', 'features', 'delegation'], false)
  const text = doc.toString()
  if (parseDocument(text).errors.length > 0) throw new Error('generated MCode delegation config failed YAML verification')
  return text
}
