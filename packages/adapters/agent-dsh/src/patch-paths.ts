/** DSH ACP patch overlay ordering shared by the sidecar entrypoint and tests. */

import { delimiter } from 'node:path'

/** Required writable-roots overlay baked into the SHE DSH worker image. */
export const DEFAULT_DSH_REQUIRED_PATCH_PATH = '/opt/she/dsh-acp/acp-outbox.cordis.patch.yml'

export function pathListEnv(name: string, env: NodeJS.ProcessEnv = process.env): readonly string[] {
  return (env[name]?.trim() ?? '')
    .split(delimiter)
    .map(item => item.trim())
    .filter(item => item !== '')
}

function uniquePaths(paths: readonly string[]): readonly string[] {
  const result: string[] = []
  for (const path of paths) {
    const normalized = path.trim()
    if (normalized === '' || result.includes(normalized)) continue
    result.push(normalized)
  }
  return result
}

/**
 * Resolve DSH patch overlays while keeping the required `/shared`/`/outbox`
 * overlay last. `SHE_DSH_PATCH_FILES` is retained as a legacy alias for extra
 * patches, but can no longer replace the required overlay.
 */
export function resolveDshPatchPaths(env: NodeJS.ProcessEnv = process.env): {
  readonly extra: readonly string[]
  readonly required: readonly string[]
} {
  const requiredPath = env.SHE_DSH_REQUIRED_PATCH?.trim() || DEFAULT_DSH_REQUIRED_PATCH_PATH
  const legacy = pathListEnv('SHE_DSH_PATCH_FILES', env).filter(path => path !== requiredPath)
  const extra = uniquePaths([
    ...pathListEnv('SHE_DSH_EXTRA_PATCH_FILES', env),
    ...legacy,
  ])
  return {
    extra,
    required: [requiredPath],
  }
}

/**
 * Compose one ordered patch list. Required overlays are always applied last so
 * a profile or user patch cannot replace `sandbox-policy` with a narrower set
 * of writable roots.
 */
export function composeDshPatchPaths(input: {
  readonly configured?: readonly string[]
  readonly minimal?: readonly string[]
  readonly required?: readonly string[]
}): readonly string[] {
  return uniquePaths([
    ...(input.configured ?? []),
    ...(input.minimal ?? []),
    ...(input.required ?? []),
  ])
}
