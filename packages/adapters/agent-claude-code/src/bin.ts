#!/usr/bin/env node
/** Standalone SHE runtime sidecar entrypoint for Claude Code ACP. */

import { join } from 'node:path'
import { booleanEnv, numberEnv, trimmedEnv } from '@she/agent-runtime'
import { ClaudeCodeRuntimeSidecar } from './runtime-sidecar.js'

function claudeCodeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC === undefined || env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC === '') {
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  }
  if (env.DISABLE_AUTOUPDATER === undefined || env.DISABLE_AUTOUPDATER === '') {
    env.DISABLE_AUTOUPDATER = '1'
  }
  if ((env.ANTHROPIC_AUTH_TOKEN === undefined || env.ANTHROPIC_AUTH_TOKEN === '')
    && env.SHE_MODEL_PROXY_API_KEY !== undefined
    && env.SHE_MODEL_PROXY_API_KEY !== '') {
    // The model-proxy sidecar replaces Authorization with the route capability;
    // this placeholder makes Claude Code send an Anthropic bearer header.
    env.ANTHROPIC_AUTH_TOKEN = env.SHE_MODEL_PROXY_API_KEY
  }
  return env
}

function claudeSessionMeta(): Readonly<Record<string, unknown>> | undefined {
  const raw = trimmedEnv('SHE_CLAUDE_CODE_DISALLOWED_TOOLS')
  if (raw === undefined) return undefined
  const disallowedTools = raw.split(',').map(item => item.trim()).filter(item => item !== '')
  if (disallowedTools.length === 0) return undefined
  return { claudeCode: { options: { disallowedTools } } }
}

async function main(): Promise<void> {
  const home = process.env.HOME?.trim() || '/home/agent'
  const sessionStatePath = trimmedEnv('SHE_CLAUDE_CODE_SESSION_STATE')
    ?? join(home, '.local', 'state', 'she', 'claude-code-sessions.json')
  const sidecarToken = trimmedEnv('SHE_CLAUDE_CODE_SIDECAR_TOKEN')
  const runtimeVersion = trimmedEnv('SHE_CLAUDE_CODE_VERSION')
  const acpSessionMeta = claudeSessionMeta()
  const sidecar = new ClaudeCodeRuntimeSidecar({
    binaryPath: trimmedEnv('SHE_CLAUDE_CODE_BINARY_PATH') ?? 'claude-agent-acp',
    args: [],
    defaultWorkspacePath: trimmedEnv('SHE_CLAUDE_CODE_WORKSPACE') ?? '/workspace',
    env: claudeCodeEnv(),
    ...(runtimeVersion === undefined ? {} : { runtimeVersion }),
    ...(sidecarToken === undefined ? {} : { sidecarBearerToken: sidecarToken }),
    ...(acpSessionMeta === undefined ? {} : { acpSessionMeta }),
    promptTimeoutMs: numberEnv('SHE_CLAUDE_CODE_PROMPT_TIMEOUT_MS', 30 * 60_000),
    toolRequestTimeoutMs: numberEnv('SHE_CLAUDE_CODE_TOOL_REQUEST_TIMEOUT_MS', 60_000),
    maxConcurrentPrompts: numberEnv('SHE_CLAUDE_CODE_MAX_CONCURRENT_PROMPTS', 2),
    enableTeamTools: booleanEnv('SHE_CLAUDE_CODE_TEAM_TOOLS', true),
    sessionStatePath,
  })
  const host = trimmedEnv('SHE_CLAUDE_CODE_SIDECAR_HOST') ?? '127.0.0.1'
  const port = numberEnv('SHE_CLAUDE_CODE_SIDECAR_PORT', 4106)
  const started = await sidecar.start(host, port)
  process.stdout.write(`${JSON.stringify({
    event: 'claude_code_runtime_sidecar_started',
    endpoint: started.endpoint,
    protocolVersion: 'she-agent-runtime.v1',
    ...(acpSessionMeta === undefined ? {} : { workerPolicy: 'custom-disallowed-tools' }),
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
