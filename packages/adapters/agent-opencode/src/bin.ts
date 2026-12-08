#!/usr/bin/env node
/** Standalone entrypoint for the in-sandbox OpenCode runtime sidecar. */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { OpenCodeRuntimeSidecar } from './runtime-sidecar.js'

function parsePort(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 4101
  const port = Number(value)
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('SHE_OPENCODE_SIDECAR_PORT must be a valid TCP port')
  return port
}

async function readPassword(): Promise<string> {
  const direct = process.env.OPENCODE_SERVER_PASSWORD?.trim()
  if (direct !== undefined && direct !== '') return direct
  const file = process.env.OPENCODE_SERVICE_FILE?.trim()
  if (file === undefined || file === '') return ''
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { password?: unknown }
    return typeof parsed.password === 'string' ? parsed.password : ''
  } catch {
    return ''
  }
}

const host = process.env.SHE_OPENCODE_SIDECAR_HOST?.trim() || '127.0.0.1'
const port = parsePort(process.env.SHE_OPENCODE_SIDECAR_PORT)
const baseUrl = process.env.OPENCODE_SERVER_URL?.trim() || 'http://127.0.0.1:4096'
const username = process.env.OPENCODE_SERVER_USERNAME?.trim() || 'opencode'
const password = await readPassword()
const home = process.env.HOME?.trim() || '/home/agent'
const sessionStatePath = process.env.SHE_OPENCODE_SESSION_STATE?.trim()
  || join(home, '.local', 'state', 'she', 'opencode-sessions.json')
const server = new OpenCodeRuntimeSidecar({
  baseUrl,
  username,
  credential: password,
  sessionStatePath,
  ...(process.env.SHE_OPENCODE_SIDECAR_TOKEN?.trim() ? { bearerToken: process.env.SHE_OPENCODE_SIDECAR_TOKEN.trim() } : {}),
})

const started = await server.start(host, port)
process.stdout.write(`${JSON.stringify({ event: 'opencode_runtime_sidecar_started', endpoint: started.endpoint, protocolVersion: 'she-agent-runtime.v1' })}\n`)

const shutdown = async (): Promise<void> => {
  await server.close().catch(() => undefined)
  process.exit(0)
}
process.once('SIGTERM', () => { void shutdown() })
process.once('SIGINT', () => { void shutdown() })
