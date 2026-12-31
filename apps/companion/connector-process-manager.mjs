/** Companion-managed connector process lifecycle. Never reads connector secret files. */

import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { createServer } from 'node:net'
import { readConnectorRegistry } from './connectors.mjs'
import { DEFAULT_DWS_BRIDGE_SCRIPT, DWS_CONNECTOR_LAUNCHER, resolveDwsBinary } from './dws-connector.mjs'

export function resolveConnectorLaunch(connector, options = {}) {
  if (connector.processMode !== 'companion-managed') {
    throw new Error(`connector ${connector.id} is not companion-managed`)
  }
  if (connector.envFile === undefined || connector.envFile === '') {
    throw new Error(`connector ${connector.id} requires envFile for companion-managed mode`)
  }
  if (!isAbsolute(connector.envFile)) throw new Error(`connector ${connector.id} envFile must be an absolute path`)
  if (connector.channel === 'dws') {
    const env = options.env ?? process.env
    const dwsCommand = resolveDwsBinary({
      command: connector.command,
      env,
      home: options.home,
      isExecutable: options.isExecutable,
    })
    const bridgeScript = options.bridgeScript
      ?? (typeof env.SHE_DWS_BRIDGE_SCRIPT === 'string' && env.SHE_DWS_BRIDGE_SCRIPT.trim() !== ''
        ? env.SHE_DWS_BRIDGE_SCRIPT.trim()
        : DEFAULT_DWS_BRIDGE_SCRIPT)
    if (/\s/.test(bridgeScript)) {
      throw new Error('dws bridge script path must not contain whitespace (dws --agent-cmd splits on whitespace)')
    }
    const args = [
      'dev', 'connect',
      '--channel', 'custom',
      '--agent-cmd', `node ${bridgeScript}`,
      '--agent-memory=false',
      '--daemon', '--alwayson',
    ]
    const launcherScript = options.launcherScript ?? DWS_CONNECTOR_LAUNCHER
    const nodePath = options.nodePath ?? process.execPath
    return {
      command: dwsCommand,
      args,
      envFile: connector.envFile,
      mode: 'dws',
      // Companion passes only the 0600 env file path to the shim; the shim
      // resolves dws credentials and supervises the detached dws daemon.
      launcher: {
        command: nodePath,
        args: [launcherScript, '--dws', dwsCommand, '--env-file', connector.envFile, '--', ...args],
      },
    }
  }
  const command = connector.channel === 'feishu'
    ? 'feishu4dsh-gateway'
    : connector.channel === 'dingtalk'
      ? 'dingtalk4dsh-gateway'
      : undefined
  if (command === undefined) throw new Error(`no companion-managed connector launcher for channel: ${connector.channel}`)
  return { command, args: ['--env-file', connector.envFile], envFile: connector.envFile }
}

function connectorRestartPolicy(record) {
  return record?.restartPolicy === 'on-failure' ? 'on-failure' : 'never'
}

function statusEndpointPort(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.trim() === '') return undefined
  try {
    const url = new URL(endpoint)
    if (url.port !== '') return Number(url.port)
    return url.protocol === 'https:' ? 443 : 80
  } catch {
    return undefined
  }
}

async function probeConnectorStatus(endpoint) {
  try {
    const response = await fetch(endpoint, {
      signal: AbortSignal.timeout(1_500),
      redirect: 'error',
      headers: { accept: 'application/json' },
    })
    if (!response.ok) return undefined
    const text = await response.text()
    if (text === '') return undefined
    const parsed = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function isLoopbackPortAvailable(port) {
  return new Promise(resolve => {
    const server = createServer()
    let settled = false
    const finish = available => {
      if (settled) return
      settled = true
      resolve(available)
    }
    server.once('error', () => finish(false))
    server.listen({ host: '127.0.0.1', port }, () => {
      server.close(() => finish(true))
    })
    server.unref?.()
  })
}

function defaultSleep(ms) {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

function redactLogLine(line) {
  return String(line)
    .replace(/((?:secret|token|password|authorization|api[_-]?key)\s*[=:]\s*)\S+/gi, '$1[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+/gi, 'Bearer [redacted]')
}

export class ConnectorProcessManager {
  constructor(options) {
    this.registryPath = options.registryPath
    this.env = options.env ?? process.env
    this.spawnImpl = options.spawnImpl ?? spawn
    this.now = options.now ?? Date.now
    this.stopTimeoutMs = options.stopTimeoutMs ?? 5_000
    this.setTimeoutImpl = options.setTimeoutImpl ?? setTimeout
    this.clearTimeoutImpl = options.clearTimeoutImpl ?? clearTimeout
    this.sleepImpl = options.sleepImpl ?? defaultSleep
    this.probeStatus = options.probeStatus ?? probeConnectorStatus
    this.portAvailable = options.portAvailable ?? isLoopbackPortAvailable
    this.killImpl = options.killImpl ?? ((pid, signal) => process.kill(pid, signal))
    this.records = new Map()
    /** Per-connector start guard so startup sync and UI actions cannot double-spawn. */
    this.starting = new Set()
  }

  /**
   * A companion restart loses in-memory child records while the old connector
   * can keep listening on its loopback status port. Reclaim a stale instance
   * of the same connector; for any other owner, fail closed instead of
   * entering an on-failure restart loop.
   */
  async ensureStatusEndpointAvailable(connector, record) {
    const endpoint = connector.statusEndpoint
    if (endpoint === undefined || endpoint === '') return
    const port = statusEndpointPort(endpoint)
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error(`connector ${connector.id} has an invalid statusEndpoint port: ${String(endpoint)}`)
    }
    const status = await this.probeStatus(endpoint)
    const connectorInfo = typeof status?.connectorInfo === 'object' && status.connectorInfo !== null ? status.connectorInfo : undefined
    const statusConnectorId = typeof connectorInfo?.id === 'string'
      ? connectorInfo.id
      : typeof status?.connectorId === 'string'
        ? status.connectorId
        : undefined
    const rawPid = typeof status?.process === 'object' && status.process !== null ? status.process.pid : undefined
    const pid = typeof rawPid === 'number' && Number.isSafeInteger(rawPid) ? rawPid : undefined
    if (statusConnectorId === connector.id && pid !== undefined && pid > 1 && pid !== process.pid) {
      record.lastError = `reclaiming stale connector process ${String(pid)} listening on ${endpoint}`
      record.logs.push({ at: this.now(), stream: 'system', text: record.lastError })
      try {
        this.killImpl(pid, 'SIGTERM')
      } catch (error) {
        if (error?.code !== 'ESRCH') {
          throw new Error(`connector ${connector.id} status port ${String(port)} is held by stale process ${String(pid)} and could not be stopped: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      if (await this.waitForStatusPort(port)) {
        record.lastError = null
        return
      }
      try { this.killImpl(pid, 'SIGKILL') } catch { /* best effort */ }
      if (await this.waitForStatusPort(port, 2_000)) {
        record.lastError = null
        return
      }
      throw new Error(`connector ${connector.id} status port ${String(port)} is still in use after stopping stale process ${String(pid)}`)
    }
    if (await this.portAvailable(port)) return
    const owner = statusConnectorId === undefined ? 'another process' : `connector "${statusConnectorId}"`
    throw new Error(`connector ${connector.id} status port ${String(port)} is already in use by ${owner}; stop the old connector process or assign a different statusEndpoint`)
  }

  async waitForStatusPort(port, timeoutMs = this.stopTimeoutMs) {
    const deadline = this.now() + Math.max(100, timeoutMs)
    for (;;) {
      if (await this.portAvailable(port)) return true
      if (this.now() >= deadline) return false
      await this.sleepImpl(100)
    }
  }

  async connector(id) {
    const registry = await readConnectorRegistry(this.registryPath)
    const connector = registry.connectors.find(item => item.id === id)
    if (connector === undefined) throw new Error(`connector not found: ${id}`)
    return connector
  }

  async assertEnvFile(path) {
    let info
    try {
      info = await stat(path)
    } catch (error) {
      throw new Error(`connector envFile is not readable: ${path}${error?.code === 'ENOENT' ? ' (ENOENT)' : ''}；请先在 PWA Gateway 页面填写该 Connector 的凭据并点击“保存并启动”`)
    }
    if (!info.isFile()) throw new Error(`connector envFile is not a regular file: ${path}`)
    if ((info.mode & 0o777) !== 0o600 && (info.mode & 0o777) !== 0o400) {
      throw new Error(`connector envFile must have mode 0600 or 0400: ${path}`)
    }
  }

  status(id) {
    const record = this.records.get(id)
    if (record === undefined) {
      return { id, running: false, pid: null, startedAt: null, lastExitCode: null, lastSignal: null, lastError: null, restartPolicy: 'never', restartScheduled: false, logs: [] }
    }
    return {
      id,
      running: record.child !== null,
      pid: record.child?.pid ?? null,
      startedAt: record.startedAt,
      lastExitCode: record.lastExitCode,
      lastSignal: record.lastSignal,
      lastError: record.lastError,
      restartPolicy: record.restartPolicy ?? connectorRestartPolicy(record),
      restartScheduled: record.restartTimer !== undefined,
      logs: record.logs.slice(-80),
    }
  }

  async start(id) {
    if (this.starting.has(id)) throw new Error(`connector ${id} start is already in progress`)
    this.starting.add(id)
    try {
      const connector = await this.connector(id)
      const launch = resolveConnectorLaunch(connector, { env: this.env })
      await this.assertEnvFile(launch.envFile)
      const current = this.records.get(id)
      if (current?.child !== null && current !== undefined) return this.status(id)
      const record = current ?? { child: null, startedAt: null, lastExitCode: null, lastSignal: null, lastError: null, logs: [] }
      record.stopping = false
      record.restartPolicy = connector.restartPolicy ?? 'never'
      record.restartDelayMs = connector.restartDelayMs ?? 2_000
      if (record.restartTimer !== undefined) {
        this.clearTimeoutImpl(record.restartTimer)
        record.restartTimer = undefined
      }
      this.records.set(id, record)
      try {
        await this.ensureStatusEndpointAvailable(connector, record)
      } catch (error) {
        record.child = null
        record.lastError = redactLogLine(error instanceof Error ? error.message : String(error))
        throw error
      }
      const spawnSpec = launch.launcher ?? { command: launch.command, args: launch.args }
      const child = this.spawnImpl(spawnSpec.command, spawnSpec.args, {
        env: this.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      })
      record.child = child
      record.startedAt = this.now()
      record.lastExitCode = null
      record.lastSignal = null
      record.lastError = null
      const append = stream => chunk => {
        for (const line of String(chunk).replace(/\r/g, '').split('\n')) {
          if (line === '') continue
          record.logs.push({ at: this.now(), stream, text: redactLogLine(line).slice(0, 2_000) })
          while (record.logs.length > 200) record.logs.shift()
        }
      }
      child.stdout?.on('data', append('stdout'))
      child.stderr?.on('data', append('stderr'))
      child.once?.('error', error => {
        record.child = null
        record.lastError = redactLogLine(error instanceof Error ? error.message : String(error))
        record.logs.push({ at: this.now(), stream: 'system', text: record.lastError })
      })
      child.once?.('exit', (code, signal) => {
        record.child = null
        record.lastExitCode = typeof code === 'number' ? code : null
        record.lastSignal = typeof signal === 'string' ? signal : null
        if (record.lastExitCode !== null && record.lastExitCode !== 0) record.lastError = `connector exited with code ${String(record.lastExitCode)}`
        else if (record.lastSignal !== null) record.lastError = `connector stopped by ${record.lastSignal}`
        record.logs.push({ at: this.now(), stream: 'system', text: `exited code=${String(code)} signal=${String(signal)}` })
        if (record.stopping !== true && record.restartPolicy === 'on-failure' && (code !== 0 || signal !== null)) {
          record.restartTimer = this.setTimeoutImpl(() => {
            record.restartTimer = undefined
            void this.start(id).catch(error => {
              record.lastError = redactLogLine(error instanceof Error ? error.message : String(error))
            })
          }, record.restartDelayMs ?? 2_000)
          record.restartTimer?.unref?.()
        }
      })
      return this.status(id)
    } finally {
      this.starting.delete(id)
    }
  }

  async stop(id) {
    const record = this.records.get(id)
    if (record === undefined) return this.status(id)
    record.stopping = true
    if (record.restartTimer !== undefined) {
      this.clearTimeoutImpl(record.restartTimer)
      record.restartTimer = undefined
    }
    if (record.child === null) return this.status(id)
    const child = record.child
    await new Promise(resolvePromise => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        resolvePromise()
      }
      child.once?.('exit', finish)
      try { child.kill('SIGTERM') } catch { finish() }
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* already exited */ }
        finish()
      }, this.stopTimeoutMs)
      timer.unref?.()
    })
    record.child = null
    return this.status(id)
  }

  async restart(id) {
    await this.stop(id)
    return await this.start(id)
  }

  /**
   * Start every enabled companion-managed connector that has an env file.
   * Called at companion startup after core is reachable, so upgrades and
   * launcher restarts do not leave connectors running stale code or stopped.
   * One bad connector never prevents the rest from starting.
   */
  async startEnabled() {
    const registry = await readConnectorRegistry(this.registryPath)
    const results = []
    for (const connector of registry.connectors) {
      if (connector.enabled === false || connector.processMode !== 'companion-managed') continue
      if (connector.envFile === undefined || connector.envFile.trim() === '') continue
      try {
        const status = await this.start(connector.id)
        results.push({ id: connector.id, ok: true, status })
      } catch (error) {
        results.push({ id: connector.id, ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return results
  }

  /**
   * Restart only connectors currently tracked as running. Used after a
   * connector package or core upgrade so a fresh child is spawned from the
   * new binary while intentionally stopped connectors stay stopped.
   */
  async restartRunning() {
    const ids = [...this.records.entries()]
      .filter(([, record]) => record.child !== null)
      .map(([id]) => id)
    const results = []
    for (const id of ids) {
      try {
        const status = await this.restart(id)
        results.push({ id, ok: true, status })
      } catch (error) {
        results.push({ id, ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return results
  }

  async stopAll() {
    await Promise.all([...this.records.keys()].map(id => this.stop(id).catch(() => undefined)))
  }
}
