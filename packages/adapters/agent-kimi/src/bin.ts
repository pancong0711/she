#!/usr/bin/env node
/** Standalone SHE runtime sidecar entrypoint for Kimi Code ACP. */

import { join } from 'node:path'
import { booleanEnv, numberEnv, trimmedEnv } from '@she/agent-runtime'
import { KimiRuntimeSidecar } from './runtime-sidecar.js'
import { applyKimiWorkerPolicy } from './tools-policy.js'

async function main(): Promise<void> {
  const home = process.env.HOME?.trim() || '/home/agent'
  const policy = await applyKimiWorkerPolicy(process.env)
  if (policy !== undefined) {
    process.stderr.write(JSON.stringify({
      event: 'kimi_worker_policy_applied',
      policy: 'no-subagent',
      path: policy.path,
      status: policy.status,
    }) + '\n')
  }
  const sessionStatePath = trimmedEnv('SHE_KIMI_SESSION_STATE')
    ?? join(home, '.local', 'state', 'she', 'kimi-sessions.json')
  const sidecarToken = trimmedEnv('SHE_KIMI_SIDECAR_TOKEN')
  const runtimeVersion = trimmedEnv('SHE_KIMI_VERSION')
  const sidecar = new KimiRuntimeSidecar({
    binaryPath: trimmedEnv('SHE_KIMI_BINARY_PATH') ?? 'kimi',
    args: ['acp'],
    defaultWorkspacePath: trimmedEnv('SHE_KIMI_WORKSPACE') ?? '/workspace',
    ...(runtimeVersion === undefined ? {} : { runtimeVersion }),
    ...(sidecarToken === undefined ? {} : { sidecarBearerToken: sidecarToken }),
    promptTimeoutMs: numberEnv('SHE_KIMI_PROMPT_TIMEOUT_MS', 30 * 60_000),
    toolRequestTimeoutMs: numberEnv('SHE_KIMI_TOOL_REQUEST_TIMEOUT_MS', 60_000),
    maxConcurrentPrompts: numberEnv('SHE_KIMI_MAX_CONCURRENT_PROMPTS', 2),
    enableTeamTools: booleanEnv('SHE_KIMI_TEAM_TOOLS', true),
    sessionStatePath,
  })
  const host = trimmedEnv('SHE_KIMI_SIDECAR_HOST') ?? '127.0.0.1'
  const port = numberEnv('SHE_KIMI_SIDECAR_PORT', 4104)
  const started = await sidecar.start(host, port)
  process.stdout.write(`${JSON.stringify({
    event: 'kimi_runtime_sidecar_started',
    endpoint: started.endpoint,
    protocolVersion: 'she-agent-runtime.v1',
    workerPolicy: policy === undefined ? 'standard' : 'no-subagent',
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
