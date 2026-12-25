/** Pure helpers for the sandbox “应用设置 / 重建” wizard. */

import type { SandboxView } from '@she/protocol'
import type { SandboxAgentRecipe } from './api/broker.js'

/**
 * Resolve the managed recipe that describes an existing sandbox.
 *
 * `SandboxView.agentId` is the legacy/recipe metadata id (for example
 * `codex-acp`). Fall back to the image metadata and finally the runtime kind so
 * legacy records can still offer image builds in the rebuild wizard.
 */
export function sandboxRecipeForRecreate(
  recipes: readonly SandboxAgentRecipe[],
  sandbox: SandboxView,
): SandboxAgentRecipe | undefined {
  for (const rawId of [sandbox.agentId, sandbox.agentImage?.agentId]) {
    const id = rawId?.trim() ?? ''
    if (id === '') continue
    const direct = recipes.find(recipe => recipe.id === id)
    if (direct !== undefined) return direct
  }
  const runtimeKind = sandbox.agentRuntime?.kind?.trim() ?? ''
  if (runtimeKind === '') return undefined
  return recipes.find(recipe => recipe.runtime?.kind === runtimeKind && recipe.imageBuildMode === 'runtime-worker')
    ?? recipes.find(recipe => recipe.runtime?.kind === runtimeKind)
}

/** Same deterministic tag convention used by the create/Team image builders. */
export function sandboxRecreateImageTag(recipe: SandboxAgentRecipe, version: string): string {
  const safeVersion = version.trim().replace(/[^A-Za-z0-9_.-]/g, '-')
  return `she-agent-${recipe.id}:${safeVersion}`
}

/** Base image used by Companion's `agent-image-build` job for a recipe. */
export function sandboxRecreateBuildBaseImage(recipe: SandboxAgentRecipe): string {
  return recipe.imageBuildMode === 'runtime-worker'
    ? (recipe.imageBuildBaseImage ?? 'node:24-bookworm')
    : recipe.image
}

/**
 * Candidate local images shown by the recreate wizard. Only SHE-managed image
 * names are listed to keep the picker focused; arbitrary tags can still be
 * entered manually in the image field.
 */
export function sandboxRecreateImageCandidates(input: {
  readonly sandbox: SandboxView
  readonly recipe: SandboxAgentRecipe | undefined
  readonly localImages: readonly string[]
  readonly extraImages?: readonly string[]
}): readonly string[] {
  const seen = new Set<string>()
  const add = (value: string | undefined): void => {
    const text = value?.trim() ?? ''
    if (text !== '') seen.add(text)
  }
  add(input.sandbox.image)
  if (input.recipe !== undefined) {
    add(input.recipe.image)
    const version = input.sandbox.agentImage?.agentVersion ?? input.recipe.version
    add(sandboxRecreateImageTag(input.recipe, version))
  }
  for (const image of input.localImages) {
    const text = image.trim()
    if (text.startsWith('she-')) add(text)
  }
  for (const image of input.extraImages ?? []) add(image)
  return [...seen]
}
