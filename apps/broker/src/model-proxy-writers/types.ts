/** Shared types for model-proxy agent configuration writers. */

import type { ModelProxyApiProtocol } from '@she/protocol'

export interface AgentModelProxyRouteInput {
  readonly id: string
  readonly provider: string
  /** Actual upstream origin/base URL before SHE's local model-proxy route wrapper. */
  readonly upstreamBaseUrl?: string
  /** Sandbox-local model-proxy route endpoint passed to the agent. */
  readonly endpoint: string
  readonly allowedModels: readonly string[]
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  readonly models?: readonly {
    readonly id: string
    readonly name?: string
    readonly efforts?: readonly string[]
  }[]
}

export interface AgentModelProxyConfigInput {
  readonly homeRoot: string
  readonly agentKind: string
  readonly endpoint: string
  /** Actual upstream origin/base URL for the legacy single-route form. */
  readonly upstreamBaseUrl?: string
  readonly allowedModels?: readonly string[]
  /** Multiple credential routes. When present, supersedes the single endpoint/list fields. */
  readonly routes?: readonly AgentModelProxyRouteInput[]
  /** Preferred route for the initial managed default model. Defaults to the first route. */
  readonly defaultRouteId?: string
  /** Preferred model on the default route. Defaults to that route's first allowed model. */
  readonly defaultModelId?: string
}

export type JsonRecord = Record<string, unknown>

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function record(value: unknown): JsonRecord {
  return isRecord(value) ? value : {}
}

export function uniqueModels(models: readonly string[] | undefined): readonly string[] {
  return [...new Set((models ?? []).map(model => model.trim()).filter(model => model !== ''))]
}

export interface ResolvedAgentModelRoute {
  readonly id: string
  readonly provider: string
  readonly upstreamBaseUrl?: string
  readonly endpoint: string
  readonly models: readonly string[]
  readonly apiProtocols?: readonly ModelProxyApiProtocol[]
  readonly modelMetadata?: readonly {
    readonly id: string
    readonly name?: string
    readonly efforts?: readonly string[]
  }[]
  readonly providerKey: string
  /** Human-readable provider group label shown by native agent model pickers. */
  readonly displayName: string
}

export interface ModelProxyWriterContext {
  readonly input: AgentModelProxyConfigInput
  readonly routes: readonly ResolvedAgentModelRoute[]
  /** Route selected by defaultRouteId, with a safe first-route fallback. */
  readonly defaultRoute: ResolvedAgentModelRoute
  /** Model selected by defaultModelId, with a safe first-model fallback. */
  readonly defaultModel: string
  readonly primaryEndpoint: string
  readonly primaryModels: readonly string[]
}
