#!/usr/bin/env node
/**
 * Real-Docker smoke test for preinstalled Agent image recipes.
 *
 * Usage:
 *   SHE_E2E_AGENT_IDS=opencode node scripts/e2e-agent-images.mjs
 *   SHE_E2E_AGENT_IDS=opencode,kimi,qwen \
 *   SHE_E2E_AGENT_BASE_IMAGE=docker.1panel.live/library/node:24-bookworm \
 *   node scripts/e2e-agent-images.mjs
 *
 * Requires a local base image (or registry access) and npm registry access.
 * The resulting image contains no host API key, capability token or provider secret.
 */

import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  agentImageDockerfile,
  agentImageInstallScript,
  agentImageVerifyArgs,
  validateAgentImageBuildInput,
} from '../apps/companion/sandbox-agent-image-build.mjs'
import { sandboxAgentRecipeCatalog } from '../apps/companion/sandbox-agent-recipes.mjs'

const execFileAsync = promisify(execFile)
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const ids = (process.env.SHE_E2E_AGENT_IDS?.trim() || 'opencode').split(',').map(value => value.trim()).filter(Boolean)
const baseImage = process.env.SHE_E2E_AGENT_BASE_IMAGE?.trim() || 'node:24-bookworm'
const keep = process.env.SHE_E2E_KEEP === '1'

async function docker(args, timeout = 20 * 60_000) {
  try {
    return await execFileAsync('docker', args, { timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' })
  } catch (error) {
    const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
    throw new Error(`docker ${args[0] ?? ''} failed${stderr === '' ? '' : `: ${stderr.slice(-4_000)}`}`)
  }
}

const contextDir = await mkdtemp(join(ROOT, '.she-e2e-agent-images-'))
const built = []
try {
  await docker(['image', 'inspect', baseImage], 30_000)
  for (const id of ids) {
    const recipe = sandboxAgentRecipeCatalog().find(item => item.id === id)
    if (recipe === undefined) throw new Error(`unknown Agent recipe: ${id}`)
    const input = validateAgentImageBuildInput({
      agentId: id,
      version: recipe.version,
      baseImage,
      tag: `she-agent-${id}:e2e-latest`,
      noCache: process.env.SHE_E2E_AGENT_NO_CACHE === '1',
    })
    const agentContext = join(contextDir, id)
    await docker(['run', '--rm', '--pull=never', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges', '--entrypoint', 'sh', baseImage, '-c',
      'command -v node >/dev/null && command -v npm >/dev/null && command -v sh >/dev/null && command -v grep >/dev/null'])
      .catch(() => { throw new Error(`base image ${baseImage} does not provide node, npm, sh and grep`) })
    await mkdir(agentContext, { recursive: true })
    await Promise.all([
      writeFile(join(agentContext, 'Dockerfile'), agentImageDockerfile(input.recipe, baseImage), { mode: 0o600 }),
      writeFile(join(agentContext, 'she-agent-install.sh'), agentImageInstallScript(input.recipe), { mode: 0o600 }),
    ])
    const buildArgs = ['build', '--pull=false', ...(input.noCache ? ['--no-cache'] : []), '-f', join(agentContext, 'Dockerfile'), '-t', input.tag, agentContext]
    const build = await docker(buildArgs)
    const verify = await docker(agentImageVerifyArgs(input.tag, input.recipe), 3 * 60_000)
    const imageId = (await docker(['image', 'inspect', '--format', '{{.Id}}', input.tag], 30_000)).stdout.trim()
    const labels = JSON.parse((await docker(['image', 'inspect', '--format', '{{json .Config.Labels}}', input.tag], 30_000)).stdout)
    if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) throw new Error(`image ${input.tag} returned a non-content-addressed ID: ${imageId}`)
    const expectedLabels = {
      'she.agent.id': input.agentId,
      'she.agent.version': input.version,
      'she.agent.binary': input.recipe.binary,
      'she.agent.package': input.recipe.packageName,
      'she.agent.install-prefix': `/opt/she/agents/${input.agentId}/${input.version}`,
    }
    const labelIssues = Object.entries(expectedLabels)
      .filter(([key, value]) => labels?.[key] !== value)
      .map(([key, value]) => `${key}: expected ${value}, got ${String(labels?.[key])}`)
    if (labelIssues.length > 0) throw new Error(`image ${input.tag} identity labels do not match the recipe: ${labelIssues.join('; ')}`)
    built.push({
      agentId: input.agentId,
      version: input.version,
      tag: input.tag,
      imageId,
      pinnedIdentity: {
        expectedImageId: imageId,
        expectedAgentId: input.agentId,
        expectedVersion: input.version,
        requireMetadata: true,
      },
      smoke: input.recipe.smoke.command.join(' '),
      verifyOutput: `${verify.stdout}${verify.stderr}`.trim().split('\n').slice(-8),
      labels,
      modelProxySupport: input.recipe.modelProxySupport.mode,
    })
    if (!keep) await docker(['image', 'rm', '-f', input.tag], 2 * 60_000).catch(() => undefined)
    if (build.stderr.trim() !== '') process.stderr.write(build.stderr)
  }
  process.stdout.write(`${JSON.stringify({ ok: true, baseImage, built }, null, 2)}\n`)
} finally {
  if (!keep) await rm(contextDir, { recursive: true, force: true }).catch(() => undefined)
  else process.stdout.write(`kept build contexts at ${contextDir}\n`)
}
