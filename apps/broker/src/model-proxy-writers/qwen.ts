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
  const next: JsonRecord = { ...value }
  if (isRecord(value.modelProviders)) {
    const nextProviders: JsonRecord = { ...value.modelProviders }
    if (Array.isArray(value.modelProviders.openai)) {
      const openai = value.modelProviders.openai
        .filter(route => !(isRecord(route) && route.envKey === 'SHE_MODEL_PROXY_API_KEY'))
      if (openai.length === 0) delete nextProviders.openai
      else nextProviders.openai = openai
    }
    if (Object.keys(nextProviders).length === 0) delete next.modelProviders
    else next.modelProviders = nextProviders
  }
  const model = record(value.model)
  if (typeof model.name === 'string' && managedModels.has(model.name)) {
    const { name: _managedName, ...rest } = model
    if (Object.keys(rest).length === 0) delete next.model
    else next.model = rest
  }
  if (isRecord(value.security)) {
    const nextSecurity: JsonRecord = { ...value.security }
    if (isRecord(value.security.auth)) {
      const nextAuth: JsonRecord = { ...value.security.auth }
      const remainingOpenai = Array.isArray(next.modelProviders)
        ? next.modelProviders
        : isRecord(next.modelProviders) && Array.isArray(next.modelProviders.openai)
          ? next.modelProviders.openai
          : []
      // SHE forces selectedType=openai to activate its injected provider. When
      // no OpenAI-compatible provider remains, do not leave that override behind.
      if (remainingOpenai.length === 0 && nextAuth.selectedType === 'openai') delete nextAuth.selectedType
      if (Object.keys(nextAuth).length === 0) delete nextSecurity.auth
      else nextSecurity.auth = nextAuth
    }
    if (Object.keys(nextSecurity).length === 0) delete next.security
    else next.security = nextSecurity
  }
  return next
}
