#!/usr/bin/env node
/** Standalone entrypoint for the Qwen Code 0.x runtime sidecar. */

import { join } from 'node:path'
import { QwenCode0RuntimeSidecar } from './runtime-sidecar.js'

function parsePort(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 4102
  const port = Number(value)
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('SHE_QWEN_CODE0_SIDECAR_PORT must be a valid TCP port')
  return port
}

const host = process.env.SHE_QWEN_CODE0_SIDECAR_HOST?.trim() || '127.0.0.1'
const port = parsePort(process.env.SHE_QWEN_CODE0_SIDECAR_PORT)
const baseUrl = process.env.QWEN_DAEMON_URL?.trim() || 'http://127.0.0.1:4170'
const home = process.env.HOME?.trim() || '/home/agent'
const sessionStatePath = process.env.SHE_QWEN_CODE0_SESSION_STATE?.trim()
  || join(home, '.local', 'state', 'she', 'qwen-code0-sessions.json')
const server = new QwenCode0RuntimeSidecar({
  baseUrl,
  sessionStatePath,
  ...(process.env.QWEN_DAEMON_TOKEN?.trim() ? { bearerToken: process.env.QWEN_DAEMON_TOKEN.trim() } : {}),
  ...(process.env.SHE_QWEN_CODE0_SIDECAR_TOKEN?.trim() ? { sidecarBearerToken: process.env.SHE_QWEN_CODE0_SIDECAR_TOKEN.trim() } : {}),
})

const started = await server.start(host, port)
process.stdout.write(`${JSON.stringify({ event: 'qwen_code0_runtime_sidecar_started', endpoint: started.endpoint, protocolVersion: 'she-agent-runtime.v1' })}\n`)

const shutdown = async (): Promise<void> => {
  await server.close().catch(() => undefined)
  process.exit(0)
}
process.once('SIGTERM', () => { void shutdown() })
process.once('SIGINT', () => { void shutdown() })
