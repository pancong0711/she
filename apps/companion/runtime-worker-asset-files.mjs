/**
 * Content revision for runtime-worker support assets.
 *
 * A runtime-worker image tag is version-based (for example
 * `she-dsh-acp-worker:0.1.0`), so rebuilding the image with a changed sidecar,
 * overlay or launcher must be detectable even if the tag stays the same. The
 * revision hashes exactly the companion-owned runtime files embedded into the
 * image plus the launcher environment/command contract. It never contains
 * secrets and is emitted as the non-secret Docker label
 * `she.agent.asset-revision`.
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  runtimeWorkerSidecarAsset,
  runtimeWorkerSpec,
  runtimeWorkerSupportFiles,
} from './sandbox-agent-image-build.mjs'

export const RUNTIME_WORKER_ASSETS_DIR = resolve(import.meta.dirname, 'runtime-assets')

/**
 * Compute the current runtime asset revision for a runtime-worker recipe.
 * Returns undefined for non-runtime-worker recipes or when generated companion
 * assets are missing (the build caller then emits the existing actionable
 * "run pnpm runtime:assets" error).
 */
export function runtimeWorkerAssetRevision(recipe, options = {}) {
  const spec = runtimeWorkerSpec(recipe)
  if (spec === undefined) return undefined
  const assetDir = options.assetDir === undefined ? RUNTIME_WORKER_ASSETS_DIR : resolve(String(options.assetDir))
  const sidecarName = runtimeWorkerSidecarAsset(recipe)
  if (sidecarName === undefined) return undefined
  const sidecarPath = options.sidecarPath === undefined ? resolve(assetDir, sidecarName) : resolve(String(options.sidecarPath))
  if (!existsSync(sidecarPath)) return undefined
  const hash = createHash('sha256')
  const update = (tag, value) => {
    hash.update(tag)
    hash.update('\0')
    hash.update(value)
    hash.update('\0')
  }
  update('schema', 'she-runtime-worker-assets-v1')
  update('recipe', `${recipe.id}:${spec.runtimeDir}:${spec.sidecarDestination}`)
  update('command', JSON.stringify(recipe.runtime?.command ?? []))
  update('runtimeEnvironment', JSON.stringify(spec.runtimeEnvironment ?? []))
  const supportFiles = [...runtimeWorkerSupportFiles(recipe)].sort((left, right) => left.name.localeCompare(right.name))
  for (const file of supportFiles) {
    update(`support:${file.name}:${file.mode}:${file.destination ?? ''}`, file.content ?? '')
  }
  update(`sidecar:${sidecarName}`, readFileSync(sidecarPath))
  const extraAssets = [...(spec.extraAssets ?? [])].sort((left, right) =>
    left.destination.localeCompare(right.destination) || left.asset.localeCompare(right.asset))
  for (const asset of extraAssets) {
    const path = resolve(assetDir, asset.asset)
    if (!existsSync(path)) return undefined
    update(`extra:${asset.asset}:${asset.destination}`, readFileSync(path))
  }
  return hash.digest('hex')
}
