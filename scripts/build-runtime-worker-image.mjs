#!/usr/bin/env node
/**
 * Build a runtime-worker image from the canonical Companion image recipe.
 *
 * The same helper that writes preinstalled-agent Dockerfiles in Companion is
 * used here so standalone release scripts cannot drift from runtime recipes.
 */
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { RUNTIME_WORKER_REGISTRY } from '../apps/companion/runtime-worker-registry.mjs'
import { runtimeWorkerAssetRevision } from '../apps/companion/runtime-worker-asset-files.mjs'
import {
  agentImageDockerfile,
  agentImageInstallScript,
  agentImageVerifyArgs,
  runtimeWorkerSidecarAsset,
  runtimeWorkerSpec,
  runtimeWorkerSupportFiles,
  validateAgentImageBuildInput,
} from '../apps/companion/sandbox-agent-image-build.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const RUNTIME_ASSET_SCRIPTS = new Map(RUNTIME_WORKER_REGISTRY.map(entry => [
  entry.sidecarAsset,
  { script: entry.assetBuildScript, env: entry.assetEnv },
]))
function parseArgs(argv) {
  const values = new Map()
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index]
    if (key === undefined || !key.startsWith('--')) throw new Error(`unexpected argument: ${String(key)}`)
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${key}`)
    values.set(key.slice(2), value)
    index += 1
  }
  return values
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? ROOT,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: options.stdio ?? 'inherit',
  })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) throw new Error(`${command} exited with status ${String(result.status)}`)
}

export async function writeRuntimeWorkerBuildContext({ agentId, version, baseImage, tag, npmRegistry, contextDir, assetRevision }) {
  const input = validateAgentImageBuildInput({ agentId, version, baseImage, tag })
  const spec = runtimeWorkerSpec(input.recipe)
  if (spec === undefined || runtimeWorkerSidecarAsset(input.recipe) === undefined) {
    throw new Error(`agent ${agentId} is not a runtime-worker recipe`)
  }
  const resolvedAssetRevision = assetRevision === undefined || String(assetRevision).trim() === ''
    ? runtimeWorkerAssetRevision(input.recipe)
    : String(assetRevision).trim()
  if (resolvedAssetRevision === undefined) {
    throw new Error('runtime worker asset files are missing; run pnpm runtime:assets before building this image')
  }
  await mkdir(contextDir, { recursive: true })
  await writeFile(join(contextDir, 'she-agent-install.sh'), agentImageInstallScript(input.recipe), { mode: 0o755 })
  for (const file of runtimeWorkerSupportFiles(input.recipe)) {
    await writeFile(join(contextDir, file.name), file.content, { mode: Number.parseInt(file.mode, 8) })
  }
  const sidecarAsset = runtimeWorkerSidecarAsset(input.recipe)
  if (sidecarAsset === undefined) throw new Error('runtime worker sidecar asset is missing')
  for (const asset of spec.extraAssets ?? []) {
    // Prefer the generated Companion runtime asset (what packaged builds
    // ship), but fall back to the adapter package's canonical source so the
    // standalone worker build script works without running `pnpm build` first.
    const source = [
      resolve(ROOT, 'apps/companion/runtime-assets', asset.asset),
      resolve(ROOT, 'packages/adapters/agent-dsh/dsh-profile', asset.asset),
    ].find(candidate => existsSync(candidate))
    if (source === undefined) {
      throw new Error(`runtime worker extra asset is missing: ${asset.asset}; run pnpm runtime:assets before building this image`)
    }
    await copyFile(source, join(contextDir, asset.asset))
  }
  let dockerfile = agentImageDockerfile(input.recipe, input.baseImage, { assetRevision: resolvedAssetRevision })
  if (npmRegistry !== undefined && npmRegistry.trim() !== '') {
    dockerfile = dockerfile.replace(
      'ENV NPM_CONFIG_REGISTRY=https://registry.npmmirror.com/',
      `ENV NPM_CONFIG_REGISTRY=${npmRegistry.trim()}`,
    )
  }
  await writeFile(join(contextDir, 'Dockerfile'), dockerfile)
  return { input, spec, sidecarAsset, contextDir, assetRevision: resolvedAssetRevision }
}

function buildSidecarAsset(assetName, destination) {
  const spec = RUNTIME_ASSET_SCRIPTS.get(assetName)
  if (spec === undefined) throw new Error(`no runtime asset build script registered for ${assetName}`)
  run('bash', [spec.script], { env: { [spec.env]: destination } })
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const agentId = args.get('agent-id')?.trim() ?? ''
  const version = args.get('version')?.trim() ?? ''
  const baseImage = args.get('base-image')?.trim() ?? 'node:24-bookworm'
  const tag = args.get('tag')?.trim() ?? args.get('image')?.trim() ?? ''
  const npmRegistry = args.get('npm-registry')?.trim()
  const smoke = args.get('smoke') === 'true'
  if (agentId === '' || version === '' || tag === '') {
    throw new Error('usage: build-runtime-worker-image.mjs --agent-id <id> --version <version> --tag <image> [--base-image <image>] [--npm-registry <url>] [--smoke true]')
  }
  const validated = validateAgentImageBuildInput({ agentId, version, baseImage, tag })
  const sidecarAsset = runtimeWorkerSidecarAsset(validated.recipe)
  if (sidecarAsset === undefined) throw new Error(`agent ${agentId} is not a runtime-worker recipe`)
  const contextDir = await mkdtemp(join(tmpdir(), `she-${agentId}-worker.`))
  try {
    // Generate the sidecar first so the asset revision hashes the exact bytes
    // that will be copied into the image, not a potentially stale cache file.
    const generatedSidecar = join(contextDir, 'runtime-asset.mjs')
    buildSidecarAsset(sidecarAsset, generatedSidecar)
    const assetRevision = runtimeWorkerAssetRevision(validated.recipe, { sidecarPath: generatedSidecar })
    if (assetRevision === undefined) {
      throw new Error('runtime worker extra assets are missing; run pnpm runtime:assets before building this image')
    }
    const context = await writeRuntimeWorkerBuildContext({
      agentId, version, baseImage, tag, npmRegistry, contextDir, assetRevision,
    })
    const sidecarDestination = join(contextDir, context.sidecarAsset)
    await mkdir(dirname(sidecarDestination), { recursive: true })
    await copyFile(generatedSidecar, sidecarDestination)
    run('docker', ['build', '--pull=false', '-t', context.input.tag, contextDir])
    if (smoke) {
      run('docker', agentImageVerifyArgs(context.input.tag, context.input.recipe))
    }
    process.stdout.write(`Built ${context.input.tag} (assetRevision ${context.assetRevision})\n`)
  } finally {
    await rm(contextDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
