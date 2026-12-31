/** Curated primary Sandbox Agent image choices and overflow grouping. */

import type { SandboxAgentRecipe } from './api/broker.js'

export interface PrimaryAgentRecipeDefinition {
  readonly id: string
  readonly displayName: string
  readonly hint: string
}

/** Only these four agent images are shown directly on the Sandboxes page. */
export const PRIMARY_AGENT_RECIPES: readonly PrimaryAgentRecipeDefinition[] = [
  { id: 'opencode', displayName: 'opencode', hint: 'OpenCode · 通用 coding agent' },
  { id: 'dsh-acp-minimal', displayName: 'dsh-minimal', hint: 'DeepSeek Harness · 精简工具面' },
  { id: 'dsh-acp', displayName: 'dsh-standard', hint: 'DeepSeek Harness · 标准 ACP' },
  { id: 'codex-acp', displayName: 'codex', hint: 'OpenAI Codex ACP · Responses' },
]

export const PRIMARY_AGENT_RECIPE_IDS: ReadonlySet<string> = new Set(PRIMARY_AGENT_RECIPES.map(item => item.id))

export interface PrimaryAgentRecipeOption extends PrimaryAgentRecipeDefinition {
  readonly recipe: SandboxAgentRecipe
}

export interface AgentRecipeGroups {
  readonly primary: readonly PrimaryAgentRecipeOption[]
  readonly secondary: readonly SandboxAgentRecipe[]
}

/**
 * Split the server catalog into the directly visible primary choices and
 * the overflow list rendered inside the scrollable dropdown menu.
 */
export function splitAgentRecipes(recipes: readonly SandboxAgentRecipe[]): AgentRecipeGroups {
  const byId = new Map(recipes.map(recipe => [recipe.id, recipe]))
  const primary = PRIMARY_AGENT_RECIPES.flatMap(definition => {
    const recipe = byId.get(definition.id)
    return recipe === undefined ? [] : [{ ...definition, recipe }]
  })
  const secondary = recipes.filter(recipe => !PRIMARY_AGENT_RECIPE_IDS.has(recipe.id))
  return { primary, secondary }
}

export function agentRecipeDisplayName(recipe: SandboxAgentRecipe): string {
  return PRIMARY_AGENT_RECIPES.find(item => item.id === recipe.id)?.displayName ?? recipe.label
}
