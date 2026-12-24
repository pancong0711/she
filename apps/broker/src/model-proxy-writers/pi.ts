/** Pi coding agent models.json writer for model-proxy routes. */

import { join } from 'node:path'
import type { SandboxModelProxyAgentConfigView } from '@she/protocol'
import { readJsonConfig, writeJsonConfig } from './config-io.js'
import { isRecord, record, type JsonRecord, type ModelProxyWriterContext, type ResolvedAgentModelRoute } from './types.js'

function piProvider(route: ResolvedAgentModelRoute): JsonRecord {
  return {
    baseUrl: route.endpoint,
    api: 'openai-completions',
    apiKey: 'SHE_MODEL_PROXY_API_KEY',
    models: route.models.map(model => {
      const meta = route.modelMetadata?.find(item => item.id === model)
      return { id: model, name: meta?.name ?? model }
    }),
  }
}

export async function configurePi(context: ModelProxyWriterContext): Promise<SandboxModelProxyAgentConfigView> {
  const path = join(context.input.homeRoot, '.pi', 'agent', 'models.json')
  let current: { readonly exists: boolean; readonly value?: JsonRecord }
  try {
    current = await readJsonConfig(path)
  } catch (error) {
    return {
      status: 'preserved', agentKind: 'pi', path,
      detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
    }
  }
  const providers = record(current.value?.providers)
  const nextProviders: JsonRecord = { ...providers }
  for (const key of Object.keys(nextProviders)) {
    if (key === 'she-proxy' || key.startsWith('she-proxy-')) delete nextProviders[key]
  }
  for (const route of context.routes) {
    nextProviders[route.providerKey] = piProvider(route)
  }
  const next = { ...current.value, providers: nextProviders }
  await writeJsonConfig(path, next)
  return {
    status: current.exists ? 'merged' : 'configured',
    agentKind: 'pi',
    path,
    ...(current.exists
      ? { detail: 'she-proxy providers merged; other providers preserved' }
      : { detail: 'generated she-proxy provider' }),
  }
}


/** Remove SHE-owned provider entries from Pi models.json while preserving others. */
export function cleanupPiConfig(value: JsonRecord): JsonRecord {
  const next: JsonRecord = { ...value }
  if (!isRecord(value.providers)) return next
  const nextProviders: JsonRecord = { ...value.providers }
  for (const key of Object.keys(nextProviders)) {
    if (key === 'she-proxy' || key.startsWith('she-proxy-')) delete nextProviders[key]
  }
  if (Object.keys(nextProviders).length === 0) delete next.providers
  else next.providers = nextProviders
  return next
}
