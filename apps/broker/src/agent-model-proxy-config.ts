/** Non-secret provider configuration writers for sandbox agents using the model-proxy sidecar. */

import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SandboxModelProxyAgentConfigView } from '@she/protocol'

export interface AgentModelProxyConfigInput {
  readonly homeRoot: string
  readonly agentKind: string
  readonly endpoint: string
  readonly allowedModels?: readonly string[]
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function record(value: unknown): JsonRecord {
  return isRecord(value) ? value : {}
}

function uniqueModels(models: readonly string[] | undefined): readonly string[] {
  return [...new Set((models ?? []).map(model => model.trim()).filter(model => model !== ''))]
}

async function readJsonConfig(path: string): Promise<{ readonly exists: boolean; readonly value?: JsonRecord }> {
  let info
  try {
    info = await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false }
    throw error
  }
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('agent config path must be a regular file, not a symlink')
  if (info.size > 1024 * 1024) throw new Error('agent config is too large to manage safely')
  const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown
  if (!isRecord(parsed)) throw new Error('agent config root must be a JSON object')
  return { exists: true, value: parsed }
}

async function writeJsonConfig(path: string, value: JsonRecord): Promise<void> {
  const directory = dirname(path)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmod(directory, 0o700).catch(() => undefined)
  const temporary = `${path}.she.${String(process.pid)}.${Date.now()}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
    await chmod(path, 0o600)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

function openCodeProvider(endpoint: string, models: readonly string[]): JsonRecord {
  return {
    name: 'SHE Model Proxy',
    env: ['SHE_MODEL_PROXY_API_KEY'],
    package: '@opencode/ai/providers/openai-compatible',
    settings: { baseURL: endpoint },
    models: Object.fromEntries(models.map(model => [model, { name: model }])),
  }
}

async function configureOpenCode(input: AgentModelProxyConfigInput, models: readonly string[]): Promise<SandboxModelProxyAgentConfigView> {
  const path = join(input.homeRoot, '.config', 'opencode', 'opencode.jsonc')
  let current: { readonly exists: boolean; readonly value?: JsonRecord }
  try {
    current = await readJsonConfig(path)
  } catch (error) {
    return {
      status: 'preserved', agentKind: 'opencode', path,
      detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
    }
  }
  if (current.exists) {
    const existingModel = typeof current.value?.model === 'string' ? current.value.model : undefined
    const next = {
      ...current.value,
      providers: {
        ...record(current.value?.providers),
        'she-proxy': openCodeProvider(input.endpoint, models),
      },
      ...(existingModel === undefined || existingModel.startsWith('she-proxy/')
        ? { model: `she-proxy/${models[0]!}` }
        : {}),
    }
    await writeJsonConfig(path, next)
    return {
      status: 'merged', agentKind: 'opencode', path,
      ...(existingModel === undefined || existingModel.startsWith('she-proxy/')
        ? {}
        : { detail: `existing default model ${existingModel} preserved; provider she-proxy was added` }),
    }
  }
  await writeJsonConfig(path, {
    $schema: 'https://opencode.ai/config.json',
    model: `she-proxy/${models[0]!}`,
    providers: { 'she-proxy': openCodeProvider(input.endpoint, models) },
  })
  return { status: 'configured', agentKind: 'opencode', path }
}

function qwenRoutes(endpoint: string, models: readonly string[]): readonly JsonRecord[] {
  return models.map(model => ({
    id: model,
    name: model,
    envKey: 'SHE_MODEL_PROXY_API_KEY',
    baseUrl: endpoint,
  }))
}

async function configureQwen(input: AgentModelProxyConfigInput, models: readonly string[]): Promise<SandboxModelProxyAgentConfigView> {
  const path = join(input.homeRoot, '.qwen', 'settings.json')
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
      openai: [...existingOpenAi, ...qwenRoutes(input.endpoint, models)],
    },
    security: {
      ...security,
      auth: { ...auth, selectedType: 'openai' },
    },
    model: { ...model, name: models[0]! },
  }
  await writeJsonConfig(path, next)
  return {
    status: current.exists ? 'merged' : 'configured',
    agentKind: 'qwen',
    path,
    ...(current.exists ? { detail: 'OpenAI-compatible routes were merged; other settings preserved' } : {}),
  }
}

/** Writes a provider config when SHE knows the agent's native config format. */
export async function configureAgentForModelProxy(input: AgentModelProxyConfigInput): Promise<SandboxModelProxyAgentConfigView> {
  const agentKind = input.agentKind.trim().toLowerCase()
  const models = uniqueModels(input.allowedModels)
  const normalized = agentKind === 'qwen-code' || agentKind === 'qwen' ? 'qwen' : agentKind
  if (models.length === 0) {
    return {
      status: 'skipped', agentKind: normalized,
      detail: 'allowedModels is empty; use /home/agent/.config/she/model-proxy.json and SHE_MODEL_PROXY_* environment variables',
    }
  }
  try {
    if (normalized === 'opencode') return await configureOpenCode(input, models)
    if (normalized === 'qwen') return await configureQwen(input, models)
    if (normalized === 'dsh') {
      return {
        status: 'unsupported', agentKind: normalized,
        detail: 'dsh profile/provider configuration is deployment-specific; use the non-secret SHE model-proxy binding and environment variables',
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
