/** Read-only connector registry and loopback status aggregation for SHE companion. */

import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { probeDwsConnectorStatus } from './dws-connector.mjs'

export function validateConnectorStatusEndpoint(value) {
  const text = String(value ?? '').trim()
  if (text === '') throw new Error('connector statusEndpoint must not be empty')
  let url
  try { url = new URL(text) } catch { throw new Error('connector statusEndpoint must be a valid URL') }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('connector statusEndpoint must be http(s)')
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname.toLowerCase())) {
    throw new Error('connector statusEndpoint must use a loopback host')
  }
  if (url.username !== '' || url.password !== '') throw new Error('connector statusEndpoint must not contain credentials')
  return url.toString()
}

export function parseConnectorRegistry(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('connector registry must be an object')
  if (value.schema !== 1) throw new Error('connector registry schema must be 1')
  if (!Array.isArray(value.connectors)) throw new Error('connector registry connectors must be an array')
  const ids = new Set()
  const statusEndpoints = new Set()
  const envFiles = new Set()
  return {
    schema: 1,
    connectors: value.connectors.map((item, index) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new Error(`connectors[${String(index)}] must be an object`)
      const id = typeof item.id === 'string' ? item.id.trim() : ''
      if (id === '') throw new Error(`connectors[${String(index)}].id is required`)
      if (ids.has(id)) throw new Error(`duplicate connector id: ${id}`)
      ids.add(id)
      const channel = typeof item.channel === 'string' ? item.channel.trim() : ''
      if (channel === '') throw new Error(`connectors[${String(index)}].channel is required`)
      const statusEndpoint = item.statusEndpoint === undefined || item.statusEndpoint === null
        ? ''
        : validateConnectorStatusEndpoint(item.statusEndpoint)
      if (statusEndpoint !== '') {
        if (statusEndpoints.has(statusEndpoint)) throw new Error(`duplicate connector statusEndpoint: ${statusEndpoint}`)
        statusEndpoints.add(statusEndpoint)
      }
      const envFile = item.envFile === undefined || item.envFile === null
        ? ''
        : String(item.envFile).trim()
      if (envFile !== '' && !isAbsolute(envFile)) throw new Error(`connectors[${String(index)}].envFile must be an absolute path`)
      if (envFile !== '') {
        if (envFiles.has(envFile)) throw new Error(`duplicate connector envFile: ${envFile}`)
        envFiles.add(envFile)
      }
      const restartPolicy = item.restartPolicy === undefined ? '' : item.restartPolicy
      if (restartPolicy !== '' && restartPolicy !== 'never' && restartPolicy !== 'on-failure') {
        throw new Error(`connectors[${String(index)}].restartPolicy is invalid`)
      }
      const restartDelayMs = item.restartDelayMs === undefined ? undefined : Number(item.restartDelayMs)
      if (restartDelayMs !== undefined && (!Number.isInteger(restartDelayMs) || restartDelayMs < 1000 || restartDelayMs > 60000)) {
        throw new Error(`connectors[${String(index)}].restartDelayMs must be between 1000 and 60000`)
      }
      if (!Array.isArray(item.capabilities) || item.capabilities.some(capability => typeof capability !== 'string')) {
        throw new Error(`connectors[${String(index)}].capabilities must be a string array`)
      }
      return {
        id,
        channel,
        label: typeof item.label === 'string' && item.label.trim() !== '' ? item.label.trim() : id,
        ...(statusEndpoint === '' ? {} : { statusEndpoint }),
        ...(item.processMode === 'companion-managed' || item.processMode === 'external' ? { processMode: item.processMode } : {}),
        ...(envFile === '' ? {} : { envFile }),
        ...(typeof item.command === 'string' && item.command.trim() !== '' ? { command: item.command.trim() } : {}),
        ...(restartPolicy === '' ? {} : { restartPolicy }),
        ...(restartDelayMs === undefined ? {} : { restartDelayMs }),
        capabilities: [...new Set(item.capabilities.map(capability => capability.trim()).filter(Boolean))],
        enabled: item.enabled !== false,
        ...(typeof item.version === 'string' && item.version.trim() !== '' ? { version: item.version.trim() } : {}),
        updatedAt: typeof item.updatedAt === 'number' && Number.isSafeInteger(item.updatedAt) ? item.updatedAt : 0,
      }
    }),
  }
}

export async function readConnectorRegistry(path) {
  try {
    return parseConnectorRegistry(JSON.parse(await readFile(path, 'utf8')))
  } catch (error) {
    if (error?.code === 'ENOENT') return { schema: 1, connectors: [] }
    throw new Error(`connector registry could not be loaded: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function statusErrorView(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const code = typeof value.code === 'string' ? value.code : undefined
  const message = typeof value.message === 'string' ? value.message : undefined
  const remediation = typeof value.remediation === 'string' ? value.remediation : undefined
  if (code === undefined && message === undefined) return undefined
  return {
    ...(code === undefined ? {} : { code }),
    ...(message === undefined ? {} : { message }),
    ...(remediation === undefined ? {} : { remediation }),
  }
}

function connectorStatusSummary(connector, probe) {
  const body = typeof probe.body === 'object' && probe.body !== null ? probe.body : {}
  const connectorInfo = typeof body.connectorInfo === 'object' && body.connectorInfo !== null ? body.connectorInfo : {}
  const platform = typeof body.platform === 'object' && body.platform !== null ? body.platform : {}
  const transport = typeof body.transport === 'object' && body.transport !== null ? body.transport : {}
  const she = typeof body.she === 'object' && body.she !== null ? body.she : {}
  const process = typeof body.process === 'object' && body.process !== null ? body.process : {}
  const platformError = statusErrorView(platform.lastError)
  const sheError = statusErrorView(she.lastError)
  return {
    id: connector.id,
    channel: connector.channel,
    label: connector.label,
    enabled: connector.enabled,
    configured: connector.statusEndpoint !== undefined,
    reachable: probe.reachable,
    ready: probe.reachable && body.ok === true,
    ...(probe.httpStatus === undefined ? {} : { httpStatus: probe.httpStatus }),
    ...(probe.error === undefined ? {} : { error: probe.error }),
    ...(typeof connectorInfo.id === 'string' ? { connectorId: connectorInfo.id } : {}),
    ...(typeof connectorInfo.version === 'string' ? { version: connectorInfo.version } : {}),
    ...(typeof platform.connected === 'boolean' ? { platformConnected: platform.connected } : {}),
    ...(typeof platform.lastEventAt === 'number' ? { lastEventAt: platform.lastEventAt } : {}),
    ...(typeof platform.reconnecting === 'boolean' ? { platformReconnecting: platform.reconnecting } : {}),
    ...(platformError === undefined ? {} : { platformError }),
    ...(typeof transport.connected === 'boolean' ? { transportConnected: transport.connected } : {}),
    ...(typeof she.reachable === 'boolean' ? { sheReachable: she.reachable } : {}),
    ...(typeof she.connected === 'boolean' ? { sheConnected: she.connected } : {}),
    ...(typeof she.state === 'string' ? { sheState: she.state } : {}),
    ...(typeof she.protocolVersion === 'string' ? { sheProtocolVersion: she.protocolVersion } : {}),
    ...(typeof she.serverVersion === 'string' ? { sheServerVersion: she.serverVersion } : {}),
    ...(sheError === undefined ? {} : { sheError }),
    ...(typeof body.reconnecting === 'boolean' ? { reconnecting: body.reconnecting } : {}),
    ...(typeof process.state === 'string' ? { processState: process.state } : {}),
    ...(typeof body.startupFailure === 'object' && body.startupFailure !== null ? {
      startupFailure: {
        ...(typeof body.startupFailure.code === 'string' ? { code: body.startupFailure.code } : {}),
        ...(typeof body.startupFailure.message === 'string' ? { message: body.startupFailure.message } : {}),
      },
    } : {}),
    capabilities: Array.isArray(body.capabilities) ? body.capabilities.filter(item => typeof item === 'string') : connector.capabilities,
  }
}

function dwsConnectorStatusSummary(connector, report) {
  return {
    id: connector.id,
    channel: connector.channel,
    label: connector.label,
    enabled: connector.enabled,
    configured: connector.envFile !== undefined || report.state !== 'not_running',
    reachable: true,
    ready: report.state === 'healthy',
    connectorId: connector.id,
    ...(report.clientId === '' ? {} : { clientId: report.clientId }),
    platformConnected: report.state === 'healthy',
    platformReconnecting: report.state === 'degraded',
    transportConnected: report.state === 'healthy' || report.state === 'degraded',
    reconnecting: report.state === 'degraded',
    processState: report.state,
    dwsState: report.state,
    dwsPid: report.pid,
    dwsSupervised: report.supervised,
    dwsDetail: report.detail,
    dwsLastError: report.lastError,
    dwsUptimeSec: report.uptimeSec,
    dwsConnectedAgoSec: report.connectedAgoSec,
    dwsLastPushAgoSec: report.lastPushAgoSec,
    dwsLastReplyAgoSec: report.lastReplyAgoSec,
    dwsLogPath: report.logPath,
    capabilities: connector.capabilities,
  }
}

function dwsUnavailableStatus(connector, message) {
  return {
    id: connector.id,
    channel: connector.channel,
    label: connector.label,
    enabled: connector.enabled,
    configured: connector.envFile !== undefined,
    reachable: false,
    ready: false,
    error: message,
    dwsState: 'unknown',
    dwsError: message,
    capabilities: connector.capabilities,
  }
}

async function probeStatusEndpoint(endpoint) {
  try {
    const response = await fetch(endpoint, {
      signal: AbortSignal.timeout(3_000),
      redirect: 'error',
      headers: { accept: 'application/json' },
    })
    const text = await response.text()
    let body
    try { body = text === '' ? undefined : JSON.parse(text) } catch { body = undefined }
    return { reachable: true, httpStatus: response.status, ...(body === undefined ? {} : { body }) }
  } catch (error) {
    return { reachable: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function connectorStatuses(path, options = {}) {
  const registry = await readConnectorRegistry(path)
  const probeDws = typeof options.probeDws === 'function'
    ? options.probeDws
    : async connector => await probeDwsConnectorStatus(connector, options)
  return {
    schema: 1,
    checkedAt: Date.now(),
    connectors: await Promise.all(registry.connectors.map(async connector => {
      if (connector.channel === 'dws') {
        try {
          const report = await probeDws(connector)
          return dwsConnectorStatusSummary(connector, report)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (connector.statusEndpoint !== undefined) {
            const probe = await probeStatusEndpoint(connector.statusEndpoint)
            return {
              ...connectorStatusSummary(connector, probe),
              dwsState: 'unknown',
              dwsError: message,
              ready: false,
            }
          }
          return dwsUnavailableStatus(connector, message)
        }
      }
      const probe = connector.statusEndpoint === undefined
        ? { reachable: false, error: 'status endpoint is not configured' }
        : await probeStatusEndpoint(connector.statusEndpoint)
      return connectorStatusSummary(connector, probe)
    })),
  }
}
