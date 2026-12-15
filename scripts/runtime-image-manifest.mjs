#!/usr/bin/env node
/** Generate a deterministic local manifest for SHE runtime-sidecar worker images. */
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const args = process.argv.slice(2).reduce((acc, item, index, list) => {
  if (item.startsWith('--') && list[index + 1] !== undefined) acc[item.slice(2)] = list[index + 1]
  return acc
}, {})
const root = resolve(args.root ?? process.cwd())
const out = resolve(root, args.out ?? 'artifacts/runtime-images/runtime-image-manifest.json')
const requireAll = args['require-all'] === 'true' || process.env.SHE_REQUIRE_RUNTIME_IMAGES === '1'

const runtimes = [
  {
    id: 'qoder',
    image: process.env.SHE_QODER_WORKER_IMAGE?.trim() || 'she-qoder-worker:0.1.0',
    builder: 'scripts/build-qoder-worker-image.sh',
    port: 4100,
    expectedEnv: ['QODER_SDK_VERSION', 'QODERCLI_VERSION'],
  },
  {
    id: 'opencode',
    image: process.env.SHE_OPENCODE_WORKER_IMAGE?.trim() || 'she-opencode-worker:0.1.0',
    builder: 'scripts/build-opencode-worker-image.sh',
    port: 4101,
    expectedEnv: ['SHE_OPENCODE_VERSION'],
  },
  {
    id: 'qwen-code-0',
    image: process.env.SHE_QWEN_CODE0_WORKER_IMAGE?.trim() || 'she-qwen-code0-worker:0.1.0',
    builder: 'scripts/build-qwen-code0-worker-image.sh',
    port: 4102,
    expectedEnv: ['SHE_QWEN_CODE0_BACKEND', 'SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS', 'SHE_QWEN_CODE0_SIDECAR_PORT'],
  },
  {
    id: 'dsh',
    image: process.env.SHE_DSH_WORKER_IMAGE?.trim() || 'she-dsh-acp-worker:0.1.0',
    builder: 'scripts/build-dsh-worker-image.sh',
    port: 4103,
    expectedEnv: ['SHE_DSH_VERSION', 'SHE_DSH_DEFAULT_MODE', 'SHE_DSH_MINIMAL_PATCH_PATH'],
  },
  {
    id: 'dsh-acp-minimal',
    image: process.env.SHE_DSH_MINIMAL_WORKER_IMAGE?.trim() || 'she-dsh-acp-minimal-worker:0.1.0',
    builder: 'scripts/build-dsh-acp-minimal-worker-image.sh',
    port: 4103,
    expectedEnv: ['SHE_DSH_VERSION', 'SHE_DSH_DEFAULT_MODE', 'SHE_DSH_MINIMAL_PATCH_PATH'],
  },
]

async function inspect(image) {
  try {
    const { stdout } = await execFileAsync('docker', ['image', 'inspect', image], { encoding: 'utf8', timeout: 20_000, maxBuffer: 16 * 1024 * 1024 })
    const parsed = JSON.parse(stdout)
    return Array.isArray(parsed) ? parsed[0] : undefined
  } catch {
    return undefined
  }
}

const images = []
for (const runtime of runtimes) {
  const base = {
    id: runtime.id,
    image: runtime.image,
    builder: runtime.builder,
    port: runtime.port,
    expectedEnv: runtime.expectedEnv,
  }
  const image = await inspect(runtime.image)
  if (image === undefined) {
    images.push({ ...base, status: 'missing' })
    continue
  }
  const env = Array.isArray(image.Config?.Env) ? image.Config.Env : []
  const versions = Object.fromEntries(runtime.expectedEnv.flatMap(key => {
    const prefix = `${key}=`
    const value = env.find(item => typeof item === 'string' && item.startsWith(prefix))
    return value === undefined ? [] : [[key, value.slice(prefix.length)]]
  }))
  images.push({
    ...base,
    status: 'present',
    imageId: image.Id,
    repoTags: image.RepoTags ?? [],
    repoDigests: image.RepoDigests ?? [],
    createdAt: image.Created ?? null,
    os: image.Os ?? null,
    architecture: image.Architecture ?? null,
    sizeBytes: typeof image.Size === 'number' ? image.Size : null,
    versions,
  })
}

const missing = images.filter(item => item.status === 'missing')
const manifest = {
  schema: 1,
  name: 'she-runtime-sidecar-images',
  generatedAt: new Date().toISOString(),
  commit: (await execFileAsync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' })).stdout.trim(),
  images,
  summary: {
    total: images.length,
    present: images.filter(item => item.status === 'present').length,
    missing: missing.length,
  },
  complete: missing.length === 0,
}
await mkdir(dirname(out), { recursive: true })
await writeFile(out, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 })
process.stdout.write(`${out}\n`)
if (requireAll && missing.length > 0) {
  process.stderr.write(`missing runtime images: ${missing.map(item => item.image).join(', ')}\n`)
  process.exitCode = 1
}
