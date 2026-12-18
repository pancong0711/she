#!/usr/bin/env node
/** Standalone SHE runtime sidecar entrypoint for OpenAI Codex ACP. */

import { join } from 'node:path'
import { booleanEnv, numberEnv, trimmedEnv } from '@she/agent-runtime'
import { CodexRuntimeSidecar } from './runtime-sidecar.js'

function codexEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  // The sidecar is a headless runtime host: Codex must not try to launch a
  // desktop browser for interactive login. Pre-seeded auth.json or API/provider
  // environment variables continue to work.
  if (env.NO_BROWSER === undefined || env.NO_BROWSER === '') {
    env.NO_BROWSER = '1'
  }
  return env
}

async function main(): Promise<void> {
  const home = process.env.HOME?.trim() || '/home/agent'
  const sessionStatePath = trimmedEnv('SHE_CODEX_SESSION_STATE')
    ?? join(home, '.local', 'state', 'she', 'codex-sessions.json')
  const sidecarToken = trimmedEnv('SHE_CODEX_SIDECAR_TOKEN')
  const runtimeVersion = trimmedEnv('SHE_CODEX_VERSION')
  const sidecar = new CodexRuntimeSidecar({
    binaryPath: trimmedEnv('SHE_CODEX_BINARY_PATH') ?? 'codex-acp',
    args: [],
    defaultWorkspacePath: trimmedEnv('SHE_CODEX_WORKSPACE') ?? '/workspace',
    env: codexEnv(),
    ...(runtimeVersion === undefined ? {} : { runtimeVersion }),
    ...(sidecarToken === undefined ? {} : { sidecarBearerToken: sidecarToken }),
    promptTimeoutMs: numberEnv('SHE_CODEX_PROMPT_TIMEOUT_MS', 30 * 60_000),
    toolRequestTimeoutMs: numberEnv('SHE_CODEX_TOOL_REQUEST_TIMEOUT_MS', 60_000),
    maxConcurrentPrompts: numberEnv('SHE_CODEX_MAX_CONCURRENT_PROMPTS', 2),
    enableTeamTools: booleanEnv('SHE_CODEX_TEAM_TOOLS', true),
    sessionStatePath,
  })
  const host = trimmedEnv('SHE_CODEX_SIDECAR_HOST') ?? '127.0.0.1'
  const port = numberEnv('SHE_CODEX_SIDECAR_PORT', 4107)
  const started = await sidecar.start(host, port)
  process.stdout.write(`${JSON.stringify({
    event: 'codex_runtime_sidecar_started',
    endpoint: started.endpoint,
    protocolVersion: 'she-agent-runtime.v1',
  })}\n`)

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
