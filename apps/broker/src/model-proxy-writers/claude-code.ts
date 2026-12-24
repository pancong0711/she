/** Claude Code settings.json writer for Anthropic Messages model-proxy routes. */

import { join } from 'node:path'
import type { SandboxModelProxyAgentConfigView } from '@she/protocol'
import { apiProtocolsAllowRequirement } from '../model-proxy-protocol.js'
import { readJsonConfig, writeJsonConfig } from './config-io.js'
import { record, type JsonRecord, type ModelProxyWriterContext } from './types.js'

const MANAGED_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
] as const

/**
 * Claude Code's Anthropic SDK appends `/v1/messages` to ANTHROPIC_BASE_URL.
 * SHE route endpoints may end in `/v1` when the upstream base URL is root or
 * includes `/v1`; strip that one trailing segment so Claude does not call
 * `/v1/v1/messages`. A provider path such as `/api/anthropic` is preserved.
 */
function claudeAnthropicBaseUrl(endpoint: string): string {
  return endpoint.replace(/\/+$/, '').replace(/\/v1$/, '')
}

export async function configureClaudeCode(context: ModelProxyWriterContext): Promise<SandboxModelProxyAgentConfigView> {
  const path = join(context.input.homeRoot, '.claude', 'settings.json')
  let current: { readonly exists: boolean; readonly value?: JsonRecord }
  try {
    current = await readJsonConfig(path)
  } catch (error) {
    return {
      status: 'preserved',
      agentKind: 'claude-code',
      path,
      detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
    }
  }
  if (context.routes.length !== 1) {
    return {
      status: 'preserved',
      agentKind: 'claude-code',
      path,
      detail: 'Claude Code settings.json supports one ANTHROPIC_BASE_URL; multiple model-proxy routes require separate sandboxes; existing config was not modified',
    }
  }
  const route = context.routes[0]!
  if (!apiProtocolsAllowRequirement(route.apiProtocols, ['anthropic-messages'])) {
    return {
      status: 'failed',
      agentKind: 'claude-code',
      path,
      detail: `Claude Code requires an Anthropic Messages route; route "${route.id}" declares ${(route.apiProtocols ?? []).join(', ')}; existing config was not modified`,
    }
  }
  const models = [...new Set(route.models)]
  const firstModel = models[0]
  if (firstModel === undefined) {
    return {
      status: 'preserved',
      agentKind: 'claude-code',
      path,
      detail: 'Claude Code model-proxy route has no allowed model; existing config was not modified',
    }
  }
  const existingEnv = record(current.value?.env)
  const nextEnv: JsonRecord = { ...existingEnv }
  for (const key of MANAGED_ENV_KEYS) delete nextEnv[key]
  nextEnv.ANTHROPIC_BASE_URL = claudeAnthropicBaseUrl(route.endpoint)
  nextEnv.ANTHROPIC_AUTH_TOKEN = 'she-sidecar-managed'
  nextEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  const next: JsonRecord = {
    ...current.value,
    model: firstModel,
    availableModels: models,
    env: nextEnv,
  }
  await writeJsonConfig(path, next)
  return {
    status: current.exists ? 'merged' : 'configured',
    agentKind: 'claude-code',
    path,
    detail: current.exists
      ? `Anthropic Messages model-proxy env and ${String(models.length)} selectable model(s) merged for ${route.providerKey}; other Claude Code settings preserved`
      : `generated Claude Code settings.json env and ${String(models.length)} selectable model(s) for ${route.providerKey}`,
  }
}


/** Remove SHE-managed Anthropic endpoint env and model selectors from Claude Code settings. */
export function cleanupClaudeConfig(value: JsonRecord, managedModels: ReadonlySet<string>): JsonRecord {
  const existingEnv = record(value.env)
  const nextEnv: JsonRecord = { ...existingEnv }
  const managedEndpoint = typeof nextEnv.ANTHROPIC_BASE_URL === 'string'
    && (nextEnv.ANTHROPIC_BASE_URL.includes('/__she/routes/') || nextEnv.ANTHROPIC_BASE_URL.startsWith('http://she-'))
  if (nextEnv.ANTHROPIC_AUTH_TOKEN === 'she-sidecar-managed') delete nextEnv.ANTHROPIC_AUTH_TOKEN
  if (managedEndpoint) {
    delete nextEnv.ANTHROPIC_BASE_URL
    delete nextEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC
  }
  for (const key of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL'] as const) {
    if (typeof nextEnv[key] === 'string' && managedModels.has(nextEnv[key] as string)) delete nextEnv[key]
  }
  const next: JsonRecord = { ...value }
  if (Object.keys(nextEnv).length === 0) delete next.env
  else next.env = nextEnv
  if (typeof value.model === 'string' && managedModels.has(value.model)) delete next.model
  if (Array.isArray(value.availableModels)
    && value.availableModels.length > 0
    && value.availableModels.every(model => typeof model === 'string' && managedModels.has(model))) {
    delete next.availableModels
  }
  return next
}
