#!/usr/bin/env node
/** Standalone SHE runtime sidecar entrypoint for MiniMax Code (MCode) ACP. */

import { join } from 'node:path'
import { booleanEnv, numberEnv, trimmedEnv } from '@she/agent-runtime'
import { McodeRuntimeSidecar } from './runtime-sidecar.js'
import { applyMcodeWorkerPolicy } from './worker-policy.js'

async function main(): Promise<void> {
  const home = process.env.HOME?.trim() || '/home/agent'
  const policy = await applyMcodeWorkerPolicy(process.env)
  if (policy !== undefined) {
    process.stderr.write(JSON.stringify({
      event: 'mcode_worker_policy_applied',
      policy: 'no-subagent',
      path: policy.path,
      status: policy.status,
    }) + '\n')
  }
  const sessionStatePath = trimmedEnv('SHE_MCODE_SESSION_STATE')
    ?? join(home, '.local', 'state', 'she', 'mcode-sessions.json')
  const sidecarToken = trimmedEnv('SHE_MCODE_SIDECAR_TOKEN')
  const runtimeVersion = trimmedEnv('SHE_MCODE_VERSION')
  const sidecar = new McodeRuntimeSidecar({
    binaryPath: trimmedEnv('SHE_MCODE_BINARY_PATH') ?? 'mcode',
    args: ['acp'],
    defaultWorkspacePath: trimmedEnv('SHE_MCODE_WORKSPACE') ?? '/workspace',
    ...(runtimeVersion === undefined ? {} : { runtimeVersion }),
    ...(sidecarToken === undefined ? {} : { sidecarBearerToken: sidecarToken }),
    promptTimeoutMs: numberEnv('SHE_MCODE_PROMPT_TIMEOUT_MS', 30 * 60_000),
    toolRequestTimeoutMs: numberEnv('SHE_MCODE_TOOL_REQUEST_TIMEOUT_MS', 60_000),
    maxConcurrentPrompts: numberEnv('SHE_MCODE_MAX_CONCURRENT_PROMPTS', 2),
    enableTeamTools: booleanEnv('SHE_MCODE_TEAM_TOOLS', true),
    sessionStatePath,
  })
  const host = trimmedEnv('SHE_MCODE_SIDECAR_HOST') ?? '127.0.0.1'
  const port = numberEnv('SHE_MCODE_SIDECAR_PORT', 4105)
  const started = await sidecar.start(host, port)
  process.stdout.write(`${JSON.stringify({
    event: 'mcode_runtime_sidecar_started',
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
