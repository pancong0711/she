#!/usr/bin/env node
/**
 * Minimal HTTP-over-Unix-socket bridge for the SHE model proxy sidecar.
 *
 * The container joins exactly one Docker network marked internal. It has no
 * provider key and no direct egress. Its only privilege is a read-only bind
 * mount of the host control-plane model-proxy Unix socket.
 */

import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { dirname } from 'node:path'

const socketPath = process.env.SHE_MODEL_PROXY_SOCKET?.trim() || ''
const capabilityFile = process.env.SHE_MODEL_PROXY_CAPABILITY_FILE?.trim() || ''
const port = Number(process.env.SHE_MODEL_PROXY_LISTEN_PORT ?? 8080)
const agentUpstream = process.env.SHE_AGENT_UPSTREAM?.trim() || ''
const agentSocketPath = process.env.SHE_AGENT_SOCKET?.trim() || ''
const [agentUpstreamHost, agentUpstreamPortText] = agentUpstream.split(':')
const agentUpstreamPort = Number(agentUpstreamPortText)
if (agentUpstream !== '' && (agentUpstreamHost === undefined || agentUpstreamHost === '' || !Number.isInteger(agentUpstreamPort) || agentUpstreamPort < 1 || agentUpstreamPort > 65535)) {
  process.stderr.write('SHE_AGENT_UPSTREAM must use host:port\n')
  process.exit(1)
}
if ((agentUpstream === '') !== (agentSocketPath === '')) {
  process.stderr.write('SHE_AGENT_UPSTREAM and SHE_AGENT_SOCKET must be configured together\n')
  process.exit(1)
}
if (socketPath === '') {
  process.stderr.write('SHE_MODEL_PROXY_SOCKET is required\n')
  process.exit(1)
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write('SHE_MODEL_PROXY_LISTEN_PORT is invalid\n')
  process.exit(1)
}
function readCapabilityToken() {
  if (capabilityFile === '') return ''
  const token = readFileSync(capabilityFile, 'utf8').trim()
  if (token === '') throw new Error('SHE_MODEL_PROXY_CAPABILITY_FILE is empty')
  return token
}

const HOP_BY_HOP = new Set([
  'connection',
  'proxy-connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
])

function reply(response, status, message) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  response.end(JSON.stringify({ error: { type: 'api_error', message } }))
}

function upstreamHeaders(headers, stripHost = false) {
  const result = {}
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP.has(key.toLowerCase())) continue
    if (stripHost && key.toLowerCase() === 'host') continue
    result[key] = value
  }
  return result
}

function forwardToAgent(request, response) {
  const upstream = httpRequest({
    host: agentUpstreamHost,
    port: agentUpstreamPort,
    path: request.url ?? '/',
    method: request.method ?? 'GET',
    headers: upstreamHeaders(request.headers, true),
  }, upstreamResponse => {
    const responseHeaders = {}
    for (const [key, value] of Object.entries(upstreamResponse.headers)) {
      if (value === undefined || HOP_BY_HOP.has(key.toLowerCase()) || key.toLowerCase() === 'set-cookie') continue
      responseHeaders[key] = value
    }
    response.writeHead(upstreamResponse.statusCode ?? 502, responseHeaders)
    upstreamResponse.pipe(response)
  })
  upstream.setTimeout(120_000, () => upstream.destroy(new Error('agent tunnel upstream timeout')))
  upstream.on('error', () => {
    if (!response.headersSent) reply(response, 502, 'sandbox agent endpoint is unavailable')
    else response.destroy()
  })
  request.pipe(upstream)
}

function probeHostProxy() {
  return new Promise(resolve => {
    const request = httpRequest({
      socketPath,
      path: '/health',
      method: 'GET',
      timeout: 1_500,
    }, response => {
      response.resume()
      resolve(response.statusCode === 200)
    })
    request.on('timeout', () => {
      request.destroy()
      resolve(false)
    })
    request.on('error', () => resolve(false))
    request.end()
  })
}

async function health(response) {
  let capability = true
  try {
    readCapabilityToken()
  } catch {
    capability = false
  }
  const hostProxy = await probeHostProxy()
  const ok = capability && hostProxy
  response.writeHead(ok ? 200 : 503, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  response.end(JSON.stringify({ ok, capability, hostProxy }))
}

const server = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/__she/health') {
    void health(response)
    return
  }
  let capabilityToken
  try {
    capabilityToken = readCapabilityToken()
  } catch {
    reply(response, 502, 'host model proxy capability is unavailable')
    return
  }
  const headers = upstreamHeaders(request.headers)
  if (capabilityToken !== '') headers.authorization = `Bearer ${capabilityToken}`
  const upstream = httpRequest({
    socketPath,
    path: request.url ?? '/',
    method: request.method ?? 'GET',
    headers,
  }, upstreamResponse => {
    const responseHeaders = {}
    for (const [key, value] of Object.entries(upstreamResponse.headers)) {
      if (value === undefined || HOP_BY_HOP.has(key.toLowerCase()) || key.toLowerCase() === 'set-cookie') continue
      responseHeaders[key] = value
    }
    response.writeHead(upstreamResponse.statusCode ?? 502, responseHeaders)
    upstreamResponse.pipe(response)
  })
  upstream.setTimeout(120_000, () => upstream.destroy(new Error('model proxy upstream timeout')))
  upstream.on('error', () => {
    if (!response.headersSent) reply(response, 502, 'host model proxy is unavailable')
    else response.destroy()
  })
  request.pipe(upstream)
})

server.listen(port, '0.0.0.0', () => {
  process.stdout.write(`she model proxy sidecar listening on 0.0.0.0:${String(port)}\n`)
})

let agentServer
if (agentSocketPath !== '') {
  mkdirSync(dirname(agentSocketPath), { recursive: true, mode: 0o700 })
  rmSync(agentSocketPath, { force: true })
  agentServer = createServer(forwardToAgent)
  agentServer.listen(agentSocketPath, () => {
    process.stdout.write(`she agent tunnel listening on ${agentSocketPath} -> ${agentUpstream}\n`)
  })
  agentServer.on('error', error => {
    process.stderr.write(`agent tunnel failed: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}

const shutdown = () => {
  server.close(() => {
    if (agentServer === undefined) {
      process.exit(0)
      return
    }
    agentServer.close(() => {
      rmSync(agentSocketPath, { force: true })
      process.exit(0)
    })
  })
  setTimeout(() => process.exit(1), 5_000).unref()
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
