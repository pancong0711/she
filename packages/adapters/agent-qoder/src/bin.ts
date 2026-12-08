#!/usr/bin/env node
/** Standalone entrypoint for the in-sandbox Qoder bridge. */

import { QoderRuntimeSidecar } from './runtime-sidecar.js'

function parsePort(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 4100
  const port = Number(value)
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('QODER_BRIDGE_PORT must be a valid TCP port')
  return port
}

const host = process.env.QODER_BRIDGE_HOST?.trim() || '127.0.0.1'
const port = parsePort(process.env.QODER_BRIDGE_PORT)
const server = new QoderRuntimeSidecar({
  ...(process.env.QODER_BRIDGE_TOKEN?.trim() ? { bearerToken: process.env.QODER_BRIDGE_TOKEN.trim() } : {}),
})

const started = await server.start(host, port)
process.stdout.write(`${JSON.stringify({ event: 'qoder_runtime_sidecar_started', endpoint: started.endpoint, protocolVersion: 'she-agent-runtime.v1' })}\n`)

const shutdown = async (): Promise<void> => {
  await server.close().catch(() => undefined)
  process.exit(0)
}
process.once('SIGTERM', () => { void shutdown() })
process.once('SIGINT', () => { void shutdown() })
