/** Pure helpers for Team-first sandbox Agent creation. */

import type { SandboxAgentImagePin, SandboxSpec } from '@she/protocol'
import type { SandboxAgentRecipe } from './api/broker.js'

/** Curated runtimes exposed by the Team quick-create path (all host-mediated Team MCP capable). */
export const TEAM_AGENT_RECIPE_IDS = [
  'dsh-acp',
  'dsh-acp-minimal',
  'kimi-acp-no-subagent',
  'mcode-acp',
  'mcode-acp-no-subagent',
  'claude-code-acp',
  'codex-acp',
  'qwen-code-0',
  'opencode',
] as const

export type TeamAgentCapabilityPolicy = 'worker' | 'coordinator'

export interface TeamAgentImagePlan {
  readonly preinstalled: boolean
  readonly image: string
  readonly build?: {
    readonly tag: string
    readonly baseImage: string
  }
}

export function curatedTeamAgentRecipes(recipes: readonly SandboxAgentRecipe[]): readonly SandboxAgentRecipe[] {
  const rank = new Map<string, number>(TEAM_AGENT_RECIPE_IDS.map((id, index) => [id, index]))
  return [...recipes]
    .filter(recipe => rank.has(recipe.id) && recipe.runtime !== undefined && recipe.runtimeStatus === 'chat-routable')
    .sort((left, right) => (rank.get(left.id) ?? 999) - (rank.get(right.id) ?? 999))
}

export function defaultTeamAgentCapability(isFirstAgent: boolean): TeamAgentCapabilityPolicy {
  return isFirstAgent ? 'coordinator' : 'worker'
}

export function teamAgentSandboxName(randomSuffix: string): string {
  const suffix = randomSuffix.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8)
  if (suffix === '') throw new Error('sandbox name suffix must contain at least one alphanumeric character')
  return `sbx-team-${suffix}`
}

export function teamAgentImageTag(recipe: SandboxAgentRecipe, version: string): string {
  return `she-agent-${recipe.id}:${version.replace(/[^A-Za-z0-9_.-]/g, '-')}`
}

/**
 * Decide whether the team Agent uses a preinstalled image and whether a build
 * is required. model-proxy sandboxes have no npm egress, so they must use a
 * preinstalled image. runtime-worker recipes are always preinstalled.
 */
export function planTeamAgentImage(
  recipe: SandboxAgentRecipe,
  version: string,
  localImages: readonly string[],
  useModelProxy: boolean,
): TeamAgentImagePlan {
  const tag = teamAgentImageTag(recipe, version)
  if (localImages.includes(tag)) return { preinstalled: true, image: tag }
  if (recipe.imageBuildMode === 'runtime-worker' && localImages.includes(recipe.image)) {
    return { preinstalled: true, image: recipe.image }
  }
  if (useModelProxy || recipe.imageBuildMode === 'runtime-worker') {
    return {
      preinstalled: true,
      image: tag,
      build: {
        tag,
        baseImage: recipe.imageBuildMode === 'runtime-worker'
          ? (recipe.imageBuildBaseImage ?? 'node:24-bookworm')
          : recipe.image,
      },
    }
  }
  return { preinstalled: false, image: recipe.image }
}

export interface BuildTeamAgentSandboxSpecInput {
  readonly groupId: string
  readonly sandboxName: string
  readonly recipe: SandboxAgentRecipe
  readonly image: string
  readonly preinstalled: boolean
  readonly networkMode: 'egress' | 'model-proxy'
  readonly teamToolsPolicy: TeamAgentCapabilityPolicy
  readonly modelProxy?: NonNullable<SandboxSpec['modelProxy']>
  readonly agentImage?: SandboxAgentImagePin
  readonly labels?: Readonly<Record<string, string>>
}

export function buildTeamAgentSandboxSpec(input: BuildTeamAgentSandboxSpecInput): SandboxSpec {
  const runtime = input.recipe.runtime
  if (runtime === undefined) throw new Error(`recipe ${input.recipe.id} does not define an agent runtime`)
  if (input.networkMode === 'model-proxy' && input.modelProxy === undefined) {
    throw new Error('model-proxy team agents require a modelProxy spec')
  }
  const command = input.preinstalled
    ? [...runtime.command]
    : [...input.recipe.bootstrap.command]
  const resources = input.recipe.recommendedResources
  return {
    name: input.sandboxName,
    role: 'utility',
    agentId: input.recipe.id,
    image: input.image,
    networkMode: input.networkMode,
    ...(resources === undefined
      ? {}
      : { resources: { cpus: resources.cpus, memoryMb: resources.memoryMb, pids: resources.pids } }),
    allowedCallers: ['main'],
    ...(input.agentImage === undefined ? {} : { agentImage: input.agentImage }),
    ...(input.modelProxy === undefined ? {} : { modelProxy: input.modelProxy }),
    command,
    labels: {
      ...(input.labels ?? {}),
      'she.recipe.id': input.recipe.id,
      'she.team.groupId': input.groupId,
      'she.team.managed': 'true',
    },
    agentRuntime: {
      kind: runtime.kind,
      mode: runtime.mode ?? 'http',
      ...(runtime.containerPort === undefined ? {} : { containerPort: runtime.containerPort }),
      ...(runtime.healthPath === undefined ? {} : { healthPath: runtime.healthPath }),
      teamToolsPolicy: input.teamToolsPolicy,
    },
  }
}
