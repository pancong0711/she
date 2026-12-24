/** Qwen Code settings.json writer for model-proxy routes. */

import { join as joinPath } from 'node:path'
import type { SandboxModelProxyAgentConfigView } from '@she/protocol'
import { readJsonConfig, writeJsonConfig } from './config-io.js'
import { isRecord, record, type JsonRecord, type ModelProxyWriterContext } from './types.js'

function qwenRouteEntries(context: ModelProxyWriterContext): readonly JsonRecord[] {
  return context.routes.flatMap(route => route.models.map(model => ({
    id: model,
    name: model,
    envKey: 'SHE_MODEL_PROXY_API_KEY',
    baseUrl: route.endpoint,
  })))
}

export async function configureQwen(context: ModelProxyWriterContext): Promise<SandboxModelProxyAgentConfigView> {
  const path = joinPath(context.input.homeRoot, '.qwen', 'settings.json')
  let current: { readonly exists: boolean; readonly value?: JsonRecord }
  try {
    current = await readJsonConfig(path)
  } catch (error) {
    return {
      status: 'preserved', agentKind: 'qwen', path,
      detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
    }
  }
  const modelProviders = record(current.value?.modelProviders)
  const existingOpenAi = Array.isArray(modelProviders.openai)
    ? modelProviders.openai.filter(route => !(isRecord(route) && route.envKey === 'SHE_MODEL_PROXY_API_KEY'))
    : []
  const security = record(current.value?.security)
  const auth = record(security.auth)
  const model = record(current.value?.model)
  const next = {
    ...current.value,
    modelProviders: {
      ...modelProviders,
      openai: [...existingOpenAi, ...qwenRouteEntries(context)],
    },
    security: {
      ...security,
      auth: { ...auth, selectedType: 'openai' },
    },
    model: { ...model, name: context.primaryModels[0]! },
  }
  await writeJsonConfig(path, next)
  return {
    status: current.exists ? 'merged' : 'configured',
    agentKind: 'qwen',
    path,
    ...(current.exists ? { detail: 'OpenAI-compatible routes were merged; other settings preserved' } : {}),
  }
}


/** Remove SHE-injected OpenAI-compatible providers from Qwen settings.json. */
export function cleanupQwenConfig(value: JsonRecord, managedModels: ReadonlySet<string>): JsonRecord {
  const modelProviders = record(value.modelProviders)
  const openai = Array.isArray(modelProviders.openai)
    ? modelProviders.openai.filter(route => !(isRecord(route) && route.envKey === 'SHE_MODEL_PROXY_API_KEY'))
    : []
  const next: JsonRecord = {
    ...value,
    modelProviders: { ...modelProviders, openai },
  }
  const model = record(value.model)
  if (typeof model.name === 'string' && managedModels.has(model.name)) {
    const { name: _managedName, ...rest } = model
    next.model = rest
  }
  return next
}
