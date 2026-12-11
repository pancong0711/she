#!/usr/bin/env node
/** Standalone entrypoint for the Qwen Code 0.x runtime sidecar. */

import { join } from 'node:path'
import { QwenCode0AcpRuntimeSidecar } from './acp-runtime-sidecar.js'
import { parseQwenCode0Backend, qwenCode0BackendDeprecationNotice } from './backend-policy.js'
import { QwenCode0RuntimeSidecar } from './runtime-sidecar.js'

function numberEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim()
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback
}

function booleanEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase()
  if (raw === undefined || raw === '') return fallback
  if (raw === '1' || raw === 'true' || raw === 'yes') return true
  if (raw === '0' || raw === 'false' || raw === 'no') return false
  return fallback
}

const host = process.env.SHE_QWEN_CODE0_SIDECAR_HOST?.trim() || '127.0.0.1'
const port = numberEnv('SHE_QWEN_CODE0_SIDECAR_PORT', 4102)
const home = process.env.HOME?.trim() || '/home/agent'
const sessionStatePath = process.env.SHE_QWEN_CODE0_SESSION_STATE?.trim()
  || join(home, '.local', 'state', 'she', 'qwen-code0-sessions.json')
const backend = parseQwenCode0Backend(process.env.SHE_QWEN_CODE0_BACKEND)
const enableTeamTools = booleanEnv('SHE_QWEN_CODE0_TEAM_TOOLS', true)
const sidecarToken = process.env.SHE_QWEN_CODE0_SIDECAR_TOKEN?.trim()
const runtimeVersion = process.env.SHE_QWEN_CODE0_VERSION?.trim()

if (backend === undefined) {
  process.stderr.write(`Unsupported SHE_QWEN_CODE0_BACKEND: ${process.env.SHE_QWEN_CODE0_BACKEND ?? ''}\n`)
  process.exit(1)
}
const deprecationNotice = qwenCode0BackendDeprecationNotice(backend)
if (deprecationNotice !== undefined) {
  process.stderr.write(`${JSON.stringify({ event: 'qwen_code0_backend_deprecated', backend, message: deprecationNotice })}\n`)
}

let server: QwenCode0AcpRuntimeSidecar | QwenCode0RuntimeSidecar
if (backend === 'daemon-http') {
  const baseUrl = process.env.QWEN_DAEMON_URL?.trim() || 'http://127.0.0.1:4170'
  server = new QwenCode0RuntimeSidecar({
    baseUrl,
    ...(process.env.SHE_QWEN_CODE0_ADAPTER_VERSION?.trim() ? { adapterVersion: process.env.SHE_QWEN_CODE0_ADAPTER_VERSION.trim() } : {}),
    ...(runtimeVersion ? { runtimeVersion } : {}),
    sessionStatePath,
    ...(process.env.QWEN_DAEMON_TOKEN?.trim() ? { bearerToken: process.env.QWEN_DAEMON_TOKEN.trim() } : {}),
    ...(sidecarToken ? { sidecarBearerToken: sidecarToken } : {}),
  })
  void server.start(host, port).then(started => {
    process.stdout.write(`${JSON.stringify({ event: 'qwen_code0_runtime_sidecar_started', backend: 'daemon-http', endpoint: started.endpoint, protocolVersion: 'she-agent-runtime.v1' })}\n`)
  }).catch(error => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
    process.exit(1)
  })
} else if (backend === 'acp') {
  server = new QwenCode0AcpRuntimeSidecar({
    binaryPath: process.env.SHE_QWEN_CODE0_BINARY_PATH?.trim() || 'qwen',
    args: ['--acp'],
    defaultWorkspacePath: process.env.SHE_QWEN_CODE0_WORKSPACE?.trim() || '/workspace',
    ...(runtimeVersion ? { runtimeVersion } : {}),
    ...(sidecarToken ? { sidecarBearerToken: sidecarToken } : {}),
    promptTimeoutMs: numberEnv('SHE_QWEN_CODE0_PROMPT_TIMEOUT_MS', 30 * 60_000),
    toolRequestTimeoutMs: numberEnv('SHE_QWEN_CODE0_TOOL_REQUEST_TIMEOUT_MS', 60_000),
    maxConcurrentPrompts: numberEnv('SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS', 2),
    enableTeamTools,
    sessionStatePath,
  })
  void server.start(host, port).then(started => {
    process.stdout.write(`${JSON.stringify({ event: 'qwen_code0_runtime_sidecar_started', backend: 'acp', endpoint: started.endpoint, protocolVersion: 'she-agent-runtime.v1' })}\n`)
  }).catch(error => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
    process.exit(1)
  })
}

let closing = false
const shutdown = (): void => {
  if (closing) return
  closing = true
  void server.close().finally(() => process.exit(0))
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
