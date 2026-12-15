#!/usr/bin/env node
/** Standalone SHE dsh ACP runtime sidecar entrypoint. */

import { delimiter, join } from 'node:path'
import { DshRuntimeSidecar } from './runtime-sidecar.js'

function numberEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim()
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback
}

function pathListEnv(name: string): string[] {
  return (process.env[name]?.trim() ?? '')
    .split(delimiter)
    .map(item => item.trim())
    .filter(item => item !== '')
}

function defaultDshMode(): 'standard' | 'minimal' {
  const raw = process.env.SHE_DSH_DEFAULT_MODE?.trim()
  if (raw === undefined || raw === '') return 'standard'
  if (raw === 'standard' || raw === 'minimal') return raw
  throw new Error('SHE_DSH_DEFAULT_MODE must be "standard" or "minimal"')
}

async function main(): Promise<void> {
  const home = process.env.HOME?.trim() || '/home/agent'
  const sessionStatePath = process.env.SHE_DSH_SESSION_STATE?.trim()
    || join(home, '.local', 'state', 'she', 'dsh-sessions.json')
  const patchPaths = pathListEnv('SHE_DSH_PATCH_FILES')
  const minimalPatchPaths = pathListEnv('SHE_DSH_MINIMAL_PATCH_PATH')
  const sidecar = new DshRuntimeSidecar({
    binaryPath: process.env.SHE_DSH_BINARY_PATH?.trim() || 'dsh',
    profile: process.env.SHE_DSH_PROFILE?.trim() || 'acp',
    defaultMode: defaultDshMode(),
    ...(patchPaths.length === 0 ? {} : { patchPaths }),
    ...(minimalPatchPaths.length === 0 ? {} : { minimalPatchPaths }),
    defaultWorkspacePath: process.env.SHE_DSH_WORKSPACE?.trim() || '/workspace',
    ...(process.env.SHE_DSH_VERSION?.trim() ? { runtimeVersion: process.env.SHE_DSH_VERSION.trim() } : {}),
    ...(process.env.SHE_DSH_SIDECAR_TOKEN?.trim() ? { sidecarBearerToken: process.env.SHE_DSH_SIDECAR_TOKEN.trim() } : {}),
    promptTimeoutMs: numberEnv('SHE_DSH_PROMPT_TIMEOUT_MS', 30 * 60_000),
    toolRequestTimeoutMs: numberEnv('SHE_DSH_TOOL_REQUEST_TIMEOUT_MS', 60_000),
    maxConcurrentPrompts: numberEnv('SHE_DSH_MAX_CONCURRENT_PROMPTS', 1),
    enableTeamTools: process.env.SHE_DSH_TEAM_TOOLS !== '0',
    sessionStatePath,
  })
  const host = process.env.SHE_DSH_SIDECAR_HOST?.trim() || '0.0.0.0'
  const port = numberEnv('SHE_DSH_SIDECAR_PORT', 4103)
  const started = await sidecar.start(host, port)
  process.stdout.write(`she-dsh-sidecar listening on ${started.endpoint}\n`)
  let closing = false
  const shutdown = (): void => {
    if (closing) return
    closing = true
    void sidecar.close().finally(() => process.exit(0))
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

void main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exit(1)
})
