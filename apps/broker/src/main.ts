#!/usr/bin/env node
/** Executable entrypoint for the SHE sandbox broker daemon. */

import { existsSync } from 'node:fs'
import { homedir, hostname, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { access, readFile } from 'node:fs/promises'
import { DockerCliRuntime } from './docker-runtime.js'
import { ControlPlaneModelProxyProvisioner } from './model-proxy-provisioner.js'
import { SandboxBrokerService } from './service.js'
import { BrokerServer, inboxFileRequestBodyLimit } from './server.js'

export interface BrokerConfig {
  readonly socketPath: string
  readonly dataRoot: string
  /** Broker-managed shared resources exposed at /shared/<id>. */
  readonly sharedRoot: string
  readonly registryPath: string
  readonly auditPath: string
  readonly tokenFile: string
  readonly mainActorId: string
  readonly brokerVersion: string
  readonly modelProxySocketPath: string
  readonly modelProxySidecarImage: string
  readonly modelProxySidecarBaseImage: string
  readonly modelProxySidecarPort: number
  readonly modelProxyAgentSocketRoot: string
  readonly controlSocketPath: string
  readonly controlTokenFile: string
  /** Maximum staged inbox attachment size; aligned with SHE_ATTACHMENT_MAX_BYTES. */
  readonly maxInboxFileBytes: number
}

function expandHome(path: string): string {
  if (path === '~') return homedir()
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
}

const UNIX_SOCKET_PATH_MAX_BYTES = 100

function runtimeDirectoryFits(directory: string): boolean {
  return [
    join(directory, 'broker.sock'),
    join(directory, 'model-proxy.sock'),
    join(directory, 'agent-sockets', `${'x'.repeat(20)}.sock`),
  ].every(path => Buffer.byteLength(path, 'utf8') <= UNIX_SOCKET_PATH_MAX_BYTES)
}

function chooseRuntimeDirectory(candidate: string): string {
  if (process.platform === 'win32' || runtimeDirectoryFits(candidate)) return candidate
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
  const fallbacks = [
    uid === undefined ? undefined : join(`/run/user/${uid}`, 'she'),
    join(homedir(), '.she-runtime'),
  ].filter((value): value is string => value !== undefined)
  for (const fallback of fallbacks) {
    if (runtimeDirectoryFits(fallback) && (existsSync(fallback) || existsSync(dirname(fallback)))) return fallback
  }
  return candidate
}

export function resolveSheHome(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.SHE_HOME?.trim()
  if (explicit !== undefined && explicit !== '') return expandHome(explicit)
  if (process.platform === 'win32') {
    return join(env.LOCALAPPDATA?.trim() || expandHome('~/AppData/Local'), 'SHE')
  }
  return join(env.XDG_DATA_HOME?.trim() || expandHome('~/.local/share'), 'she')
}

export function resolveBrokerConfig(env: NodeJS.ProcessEnv = process.env): BrokerConfig {
  const sheHome = resolveSheHome(env)
  const runtimeDir = chooseRuntimeDirectory(env.SHE_RUNTIME_DIR?.trim()
    || (env.XDG_RUNTIME_DIR?.trim() ? join(env.XDG_RUNTIME_DIR.trim(), 'she') : join(sheHome, 'run')))
  const configHome = env.SHE_CONFIG_HOME?.trim() || join(sheHome, 'config')
  const stateHome = env.SHE_STATE_HOME?.trim() || join(sheHome, 'state')
  const user = userInfo().username.replace(/[^a-zA-Z0-9._-]/g, '-')
  const host = hostname().replace(/[^a-zA-Z0-9._-]/g, '-')
  const requestedInboxFileBytes = Number(env.SHE_ATTACHMENT_MAX_BYTES ?? 10 * 1024 * 1024)
  const maxInboxFileBytes = Number.isInteger(requestedInboxFileBytes)
    && requestedInboxFileBytes > 0
    && requestedInboxFileBytes <= 64 * 1024 * 1024
    ? requestedInboxFileBytes
    : 10 * 1024 * 1024
  const agentSocketRoot = (() => {
    const explicit = env.SHE_AGENT_SOCKET_DIR?.trim()
    if (explicit !== undefined && explicit !== '') return expandHome(explicit)
    // Reserve room for a 25-byte deterministic socket filename.
    const fits = (directory: string): boolean => Buffer.byteLength(join(directory, `${'x'.repeat(20)}.sock`), 'utf8') <= 100
    const candidates = [
      join(runtimeDir, 'agent-sockets'),
      join(homedir(), '.she-runtime', 'agent-sockets'),
    ]
    return candidates.find(fits) ?? candidates[0]!
  })()
  return {
    socketPath: env.SHE_BROKER_SOCKET?.trim() || join(runtimeDir, 'broker.sock'),
    dataRoot: env.SHE_SANDBOX_ROOT?.trim() || join(sheHome, 'sandboxes'),
    sharedRoot: env.SHE_SHARED_ROOT?.trim() || join(sheHome, 'shared'),
    registryPath: env.SHE_BROKER_REGISTRY?.trim() || join(stateHome, 'broker', 'registry.json'),
    auditPath: env.SHE_BROKER_AUDIT?.trim() || join(stateHome, 'broker', 'audit.jsonl'),
    tokenFile: env.SHE_BROKER_TOKEN_FILE?.trim() || join(configHome, 'broker-token'),
    mainActorId: env.SHE_MAIN_ACTOR_ID?.trim() || `main:${host}:${user}`,
    brokerVersion: env.SHE_VERSION?.trim() || '0.1.0',
    modelProxySocketPath: env.SHE_MODEL_PROXY_SOCKET?.trim() || join(runtimeDir, 'model-proxy.sock'),
    modelProxySidecarImage: env.SHE_MODEL_PROXY_SIDECAR_IMAGE?.trim() || 'she-model-proxy-sidecar:0.3.0',
    modelProxySidecarBaseImage: env.SHE_MODEL_PROXY_SIDECAR_BASE_IMAGE?.trim() || 'she-sandbox-node:24.04',
    modelProxySidecarPort: (() => {
      const port = Number(env.SHE_MODEL_PROXY_SIDECAR_PORT ?? 8080)
      return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 8080
    })(),
    modelProxyAgentSocketRoot: agentSocketRoot,
    controlSocketPath: env.SHE_CONTROL_SOCKET?.trim() || join(runtimeDir, 'control.sock'),
    controlTokenFile: env.SHE_TOKEN_FILE?.trim() || join(configHome, 'token'),
    maxInboxFileBytes,
  }
}

async function readOptionalToken(path: string): Promise<string | undefined> {
  try {
    const value = (await readFile(path, 'utf8')).trim()
    return value === '' ? undefined : value
  } catch {
    return undefined
  }
}

async function findModelProxyBridgePath(explicit: string | undefined): Promise<string | undefined> {
  const candidates = [
    explicit,
    join(process.cwd(), 'sidecar', 'model-proxy-bridge.mjs'),
    join(process.cwd(), 'apps', 'broker', 'sidecar', 'model-proxy-bridge.mjs'),
  ].filter((value): value is string => typeof value === 'string' && value.trim() !== '')
  for (const candidate of candidates) {
    try {
      await access(candidate)
      return candidate
    } catch {
      // Try the next known bundle/source layout.
    }
  }
  return undefined
}

async function main(): Promise<void> {
  const config = resolveBrokerConfig()
  const modelProxyBridgePath = await findModelProxyBridgePath(process.env.SHE_MODEL_PROXY_BRIDGE?.trim())
  const service = new SandboxBrokerService({
    dataRoot: config.dataRoot,
    sharedRoot: config.sharedRoot,
    registryPath: config.registryPath,
    auditPath: config.auditPath,
    docker: new DockerCliRuntime(),
    mainActorId: config.mainActorId,
    brokerVersion: config.brokerVersion,
    maxInboxFileBytes: config.maxInboxFileBytes,
    modelProxy: {
      socketPath: config.modelProxySocketPath,
      sidecarImage: config.modelProxySidecarImage,
      sidecarBaseImage: config.modelProxySidecarBaseImage,
      sidecarPort: config.modelProxySidecarPort,
      agentSocketRoot: config.modelProxyAgentSocketRoot,
      ...(modelProxyBridgePath === undefined ? {} : { bridgePath: modelProxyBridgePath }),
    },
    modelProxyProvisioner: new ControlPlaneModelProxyProvisioner({
      socketPath: config.controlSocketPath,
      tokenFile: config.controlTokenFile,
    }),
  })
  await service.init()
  const token = await readOptionalToken(expandHome(config.tokenFile))
  const server = new BrokerServer({
    socketPath: config.socketPath,
    service,
    brokerVersion: config.brokerVersion,
    maxInboxBodyBytes: inboxFileRequestBodyLimit(config.maxInboxFileBytes),
    ...(token === undefined ? {} : { token }),
  })
  await server.start()
  process.stdout.write(`she-broker listening on ${config.socketPath}\n`)
  process.stdout.write(`sandbox data root: ${config.dataRoot}\n`)

  let reconcilingModelProxies = false
  const modelProxyReconcileTimer = setInterval(() => {
    if (reconcilingModelProxies) return
    reconcilingModelProxies = true
    void service.reconcileModelProxySidecars('broker-supervisor')
      .then(results => {
        for (const result of results) {
          if (result.action !== undefined) {
            process.stdout.write(`she-broker model-proxy reconcile ${result.name}: ${result.action}\n`)
          } else if (result.error !== undefined) {
            process.stderr.write(`she-broker model-proxy reconcile ${result.name} failed: ${result.error}\n`)
          }
        }
      })
      .catch(error => {
        process.stderr.write(`she-broker model-proxy supervisor failed: ${error instanceof Error ? error.message : String(error)}\n`)
      })
      .finally(() => { reconcilingModelProxies = false })
  }, 5_000)
  modelProxyReconcileTimer.unref()

  let pruningSharedResources = false
  const sharedResourceGcTimer = setInterval(() => {
    if (pruningSharedResources) return
    pruningSharedResources = true
    void service.pruneExpiredSharedResources()
      .then(result => {
        for (const id of result.pruned) process.stdout.write(`she-broker shared resource expired: ${id}\n`)
      })
      .catch(error => {
        process.stderr.write(`she-broker shared resource cleanup failed: ${error instanceof Error ? error.message : String(error)}\n`)
      })
      .finally(() => { pruningSharedResources = false })
  }, 60_000)
  sharedResourceGcTimer.unref()

  const shutdown = async (signal: string) => {
    process.stdout.write(`she-broker shutting down (${signal})\n`)
    clearInterval(modelProxyReconcileTimer)
    clearInterval(sharedResourceGcTimer)
    await server.close()
    process.exit(0)
  }
  process.once('SIGINT', () => void shutdown('SIGINT'))
  process.once('SIGTERM', () => void shutdown('SIGTERM'))
}

const isDirect = process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))
if (isDirect) await main()

export { main }
