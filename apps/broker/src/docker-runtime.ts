/** Docker runtime abstraction and CLI-backed implementation. */

import { execFile, spawn } from 'node:child_process'
import { dirname, basename } from 'node:path'
import { promisify } from 'node:util'
import type { SandboxExecRequest, SandboxExecResult, SandboxImagePullEvent, SandboxNetworkMode, SandboxResources, SandboxStats } from '@she/protocol'
import { BrokerError } from './errors.js'

const execFileAsync = promisify(execFile)

export interface DockerExtraMount {
  readonly source: string
  readonly destination: string
  readonly readOnly: boolean
}

export interface DockerContainerSpec {
  readonly containerName: string
  readonly sandboxName: string
  readonly role: string
  readonly image: string
  readonly networkMode: SandboxNetworkMode
  /** Actual Docker network name. Defaults to bridge/none from networkMode. */
  readonly networkName?: string
  readonly workspacePath: string
  readonly workspaceReadOnly?: boolean
  readonly inboxPath: string
  readonly outboxPath: string
  readonly homePath: string
  readonly cachePath: string
  readonly resources?: SandboxResources
  readonly labels?: Readonly<Record<string, string>>
  /** Additional non-secret container environment entries. Keys/values are validated by the broker. */
  readonly environment?: Readonly<Record<string, string>>
  readonly extraMounts?: readonly DockerExtraMount[]
  /** Command passed after the image. Arguments are never shell-interpreted. */
  readonly command?: readonly string[]
  /** Container ports to publish on 127.0.0.1 using random host ports. */
  readonly publishedPorts?: readonly number[]
}

export interface DockerProxySidecarSpec {
  readonly containerName: string
  readonly sandboxName: string
  readonly image: string
  readonly networkName: string
  /** Host Unix socket owned by the control-plane model proxy. */
  readonly socketPath: string
  readonly socketDestination?: string
  /** Optional 0600 file containing an opaque capability token for the sidecar to inject. */
  readonly capabilityTokenFile?: string
  /** Optional 0600 JSON file mapping route ids to opaque capability tokens. */
  readonly capabilityRoutesFile?: string
  /** Optional internal-network upstream (`she-<sandbox>:<port>`) for the Agent HTTP tunnel. */
  readonly agentUpstream?: string
  /** Optional host Unix socket file created by the sidecar for the Agent HTTP tunnel. */
  readonly agentSocketFile?: string
  readonly listenPort?: number
  readonly command?: readonly string[]
  /** Optional container user. Rootless Docker should omit this so container root maps to the host user. */
  readonly user?: string
  readonly labels?: Readonly<Record<string, string>>
}

export interface DockerImagePullResult {
  readonly cached: boolean
}

export interface DockerImageBuildSpec {
  readonly contextDir: string
  readonly dockerfile: string
  readonly tag: string
  readonly buildArgs?: Readonly<Record<string, string>>
}

export interface DockerImageInspectResult {
  /** Immutable content-addressed Docker image ID. */
  readonly imageId: string
  /** Repository digests (`repo@sha256:...`) when published by a registry. */
  readonly repoDigests: readonly string[]
  /** Image labels. Callers must filter to the explicitly allowed SHE labels before exposing them. */
  readonly labels: Readonly<Record<string, string>>
  readonly sizeBytes?: number
}

export interface DockerInspectResult {
  readonly state: 'running' | 'stopped' | 'missing' | 'unknown'
  /** Image reference used when the container was created (Docker `Config.Image`). */
  readonly image?: string
  /** Container labels reported by Docker (`Config.Labels`). */
  readonly labels?: Readonly<Record<string, string>>
  readonly startedAt?: number
  readonly exitCode?: number
  readonly error?: string
  readonly oomKilled?: boolean
  readonly detail?: string
  /** Published host ports keyed by Docker port key, e.g. `4096/tcp`. */
  readonly publishedPorts?: Readonly<Record<string, number>>
}

export interface DockerRuntime {
  health(): Promise<{ ok: boolean; version?: string; detail?: string }>
  isRootless(): Promise<boolean>
  createNetwork(networkName: string, options: { readonly internal: boolean }): Promise<void>
  createContainer(spec: DockerContainerSpec): Promise<void>
  createProxySidecar(spec: DockerProxySidecarSpec): Promise<void>
  start(containerName: string): Promise<void>
  stop(containerName: string): Promise<void>
  restart(containerName: string): Promise<void>
  removeContainer(containerName: string): Promise<void>
  renameContainer(from: string, to: string): Promise<void>
  removeNetwork(networkName: string): Promise<void>
  networkExists(networkName: string): Promise<boolean>
  hasImage(image: string): Promise<boolean>
  /** Inspect non-secret image identity/labels without starting a container. */
  inspectImage(image: string): Promise<DockerImageInspectResult | undefined>
  buildImage(spec: DockerImageBuildSpec): Promise<void>
  checkImageBinary(image: string, binary: string): Promise<{
    readonly available: boolean
    readonly detail?: string
    readonly imageId?: string
    readonly imageDigest?: string
    readonly labels?: Readonly<Record<string, string>>
    readonly sizeBytes?: number
  }>
  logs(containerName: string, tail: number): Promise<{ readonly lines: readonly string[]; readonly truncated: boolean }>
  pull(image: string, onEvent?: (event: SandboxImagePullEvent) => void): Promise<DockerImagePullResult>
  inspect(containerName: string): Promise<DockerInspectResult>
  stats(containerName: string): Promise<SandboxStats | undefined>
  exec(containerName: string, request: SandboxExecRequest): Promise<SandboxExecResult>
}

export function sandboxEnvironment(env: NodeJS.ProcessEnv = process.env): string[] {
  const registry = env.SHE_NPM_REGISTRY?.trim() || 'https://registry.npmmirror.com/'
  return [
    'HOME=/home/agent',
    'PATH=/home/agent/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    'XDG_CONFIG_HOME=/home/agent/.config',
    'XDG_DATA_HOME=/home/agent/.local/share',
    'XDG_CACHE_HOME=/cache',
    'NPM_CONFIG_PREFIX=/home/agent/.local',
    `NPM_CONFIG_REGISTRY=${registry}`,
    'npm_config_cache=/cache/npm',
  ]
}

/**
 * Build a Docker `--mount` value for a bind mount.
 *
 * Docker rejects a literal `rw` field in `--mount` (`invalid field 'rw' must
 * be a key=value pair`). Read-write is the default and must be expressed by
 * omitting `readonly`; read-only uses the documented `readonly` field.
 */
export function bindMountArg(source: string, destination: string, readOnly: boolean): string {
  return `type=bind,src=${source},dst=${destination}${readOnly ? ',readonly' : ''}`
}

/** Build the complete `docker run` argv. Exported so mount security can be tested without Docker. */
export function buildDockerRunArgs(spec: DockerContainerSpec): string[] {
  const args = [
    'run', '-d',
    '--pull=never',
    '--name', spec.containerName,
    '--hostname', spec.sandboxName,
    '--read-only',
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--network', spec.networkName ?? (spec.networkMode === 'none' ? 'none' : 'bridge'),
    ...sandboxEnvironment().flatMap(value => ['--env', value]),
    ...Object.entries(spec.environment ?? {}).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
    '--mount', bindMountArg(spec.workspacePath, '/workspace', spec.workspaceReadOnly === true),
    '--mount', bindMountArg(spec.inboxPath, '/inbox', true),
    '--mount', bindMountArg(spec.outboxPath, '/outbox', false),
    '--mount', bindMountArg(spec.homePath, '/home/agent', false),
    '--mount', bindMountArg(spec.cachePath, '/cache', false),
    // The main container is the untrusted workload and must be able to run
    // agent toolchains. Some Node agents (notably dsh's native-addon loader)
    // materialize and dlopen helper binaries in os.tmpdir(); noexec there
    // produces a false "no usable native binding" failure. /tmp remains an
    // isolated, size-bounded tmpfs with nosuid and no-new-privileges.
    '--tmpfs', '/tmp:rw,exec,nosuid,size=256m',
    '--label', `she.sandbox=${spec.sandboxName}`,
    '--label', `she.role=${spec.role}`,
  ]
  for (const containerPort of spec.publishedPorts ?? []) {
    args.push('--publish', `127.0.0.1::${String(containerPort)}`)
  }
  if (spec.resources?.cpus !== undefined) args.push('--cpus', String(spec.resources.cpus))
  if (spec.resources?.memoryMb !== undefined) args.push('--memory', `${String(spec.resources.memoryMb)}m`)
  if (spec.resources?.pids !== undefined) args.push('--pids-limit', String(spec.resources.pids))
  for (const mount of spec.extraMounts ?? []) {
    args.push('--mount', bindMountArg(mount.source, mount.destination, mount.readOnly))
  }
  for (const [key, value] of Object.entries(spec.labels ?? {})) args.push('--label', `${key}=${value}`)
  args.push(spec.image)
  for (const arg of spec.command ?? []) args.push(arg)
  return args
}

/** Build the complete `docker run` argv for the credential-proxy sidecar. Exported for tests. */
export function buildModelProxySidecarArgs(spec: DockerProxySidecarSpec): string[] {
  const socketDestination = spec.socketDestination ?? '/run/she/model-proxy.sock'
  const listenPort = spec.listenPort ?? 8080
  const args = [
    'run', '-d',
    '--pull=never',
    '--name', spec.containerName,
    '--hostname', spec.containerName,
    '--read-only',
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--network', spec.networkName,
    ...(spec.user === undefined ? [] : ['--user', spec.user]),
    '--env', 'HOME=/tmp',
    '--env', `SHE_MODEL_PROXY_SOCKET=${socketDestination}`,
    '--env', `SHE_MODEL_PROXY_LISTEN_PORT=${String(listenPort)}`,
    ...(spec.capabilityRoutesFile !== undefined
      ? [
          '--env', 'SHE_MODEL_PROXY_ROUTES_FILE=/run/she/model-proxy/routes.json',
          '--mount', bindMountArg(dirname(spec.capabilityRoutesFile), '/run/she/model-proxy', true),
        ]
      : spec.capabilityTokenFile === undefined
        ? []
        : [
            '--env', `SHE_MODEL_PROXY_CAPABILITY_FILE=/run/she/model-proxy/${basename(spec.capabilityTokenFile)}`,
            '--mount', bindMountArg(dirname(spec.capabilityTokenFile), '/run/she/model-proxy', true),
          ]),
    ...(spec.agentUpstream === undefined
      ? []
      : ['--env', `SHE_AGENT_UPSTREAM=${spec.agentUpstream}`]),
    ...(spec.agentSocketFile === undefined
      ? []
      : [
          '--env', 'SHE_AGENT_SOCKET=/run/she-agent/agent.sock',
          '--mount', bindMountArg(dirname(spec.agentSocketFile), '/run/she-agent', false),
        ]),
    '--mount', bindMountArg(spec.socketPath, socketDestination, true),
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=16m',
    '--label', `she.sandbox=${spec.sandboxName}`,
    '--label', 'she.role=model-proxy',
  ]
  for (const [key, value] of Object.entries(spec.labels ?? {})) args.push('--label', `${key}=${value}`)
  args.push(spec.image)
  for (const arg of spec.command ?? ['node', '/opt/she/model-proxy-bridge.mjs']) args.push(arg)
  return args
}

interface DockerState {
  readonly Status?: string
  readonly Running?: boolean
  readonly StartedAt?: string
  readonly ExitCode?: number
  readonly Error?: string
  readonly OOMKilled?: boolean
}

function parseTimestamp(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function parseBytes(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const match = /^([0-9.]+)\s*([KMGTP]?i?B)$/i.exec(value.trim())
  if (match === null) return undefined
  const number = Number(match[1])
  if (!Number.isFinite(number)) return undefined
  const unit = match[2]?.toUpperCase() ?? 'B'
  const factors: Record<string, number> = {
    B: 1,
    KB: 1_000,
    MB: 1_000_000,
    GB: 1_000_000_000,
    KIB: 1_024,
    MIB: 1_024 ** 2,
    GIB: 1_024 ** 3,
  }
  return Math.round(number * (factors[unit] ?? 1))
}

function dockerResourceLimitHint(args: readonly string[], detail: string): string {
  if (args[0] !== 'run') return ''
  if (!/NanoCPUs can not be set|kernel does not support CPU CFS scheduler/i.test(detail)) return ''
  return '\nHint: rootless Docker cannot enforce --cpus because the CPU cgroup controller is not delegated to the user manager (or cgroup v2 is unavailable). Ask an administrator to add [Service] Delegate=cpu cpuset io memory pids under /etc/systemd/system/user@.service.d/, reload systemd, and reboot or restart user@<uid>.service. Verify with: docker info --format \'{{json .Warnings}}\''
}

function dockerErrorDetail(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  const stderr = typeof (error as { stderr?: unknown }).stderr === 'string'
    ? (error as unknown as { stderr: string }).stderr.trim()
    : ''
  const stdout = typeof (error as { stdout?: unknown }).stdout === 'string'
    ? (error as unknown as { stdout: string }).stdout.trim()
    : ''
  const killed = Boolean((error as { killed?: unknown }).killed)
  const detail = stderr || stdout
  return `${error.message}${killed ? ' (command timed out or was killed)' : ''}${detail === '' ? '' : `\n${detail.slice(-4_000)}`}`
}

/** Docker CLI runtime. Arguments are fixed by SHE, never supplied by agents. */
export class DockerCliRuntime implements DockerRuntime {
  private readonly pullStallTimeoutMs: number
  private rootlessCache: boolean | undefined

  constructor(
    private readonly dockerBin = 'docker',
    private readonly timeoutMs = 20_000,
    pullStallTimeoutMs?: number,
  ) {
    const configured = pullStallTimeoutMs ?? Number(process.env.SHE_DOCKER_PULL_STALL_TIMEOUT_MS ?? 120_000)
    this.pullStallTimeoutMs = Number.isInteger(configured) && configured > 0 ? configured : 120_000
  }

  private async run(args: readonly string[], timeoutMs = this.timeoutMs): Promise<string> {
    try {
      const { stdout } = await execFileAsync(this.dockerBin, [...args], {
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        encoding: 'utf8',
      })
      return String(stdout)
    } catch (error) {
      const detail = dockerErrorDetail(error)
      throw new BrokerError('docker_failed', `docker ${args[0] ?? ''} failed: ${detail}${dockerResourceLimitHint(args, detail)}`)
    }
  }

  /** Pull explicitly, aborting only when Docker stops emitting progress. */
  async hasImage(image: string): Promise<boolean> {
    try {
      await this.run(['image', 'inspect', image], 15_000)
      return true
    } catch {
      return false
    }
  }

  async inspectImage(image: string): Promise<DockerImageInspectResult | undefined> {
    try {
      const raw = (await this.run(['image', 'inspect', '--format', '{{json .}}', image], 15_000)).trim()
      const detail = JSON.parse(raw) as {
        Id?: unknown
        RepoDigests?: unknown
        Size?: unknown
        Config?: { Labels?: unknown }
      }
      if (typeof detail.Id !== 'string' || detail.Id.trim() === '') return undefined
      const repoDigests = Array.isArray(detail.RepoDigests)
        ? detail.RepoDigests.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
        : []
      const rawLabels = detail.Config?.Labels
      const labels = rawLabels !== null && typeof rawLabels === 'object' && !Array.isArray(rawLabels)
        ? Object.fromEntries(Object.entries(rawLabels as Record<string, unknown>)
            .filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
        : {}
      return {
        imageId: detail.Id.trim(),
        repoDigests,
        labels,
        ...(typeof detail.Size === 'number' && Number.isSafeInteger(detail.Size) && detail.Size >= 0
          ? { sizeBytes: detail.Size }
          : {}),
      }
    } catch {
      return undefined
    }
  }

  async checkImageBinary(image: string, binary: string): Promise<{
    readonly available: boolean
    readonly detail?: string
    readonly imageId?: string
    readonly imageDigest?: string
    readonly labels?: Readonly<Record<string, string>>
    readonly sizeBytes?: number
  }> {
    const inspected = await this.inspectImage(image)
    const identity = inspected === undefined
      ? {}
      : {
          imageId: inspected.imageId,
          ...(inspected.repoDigests.length === 0 ? {} : { imageDigest: inspected.repoDigests[0] }),
          labels: inspected.labels,
          ...(inspected.sizeBytes === undefined ? {} : { sizeBytes: inspected.sizeBytes }),
        }
    try {
      await this.run([
        'run', '--rm', '--pull=never', '--network', 'none', '--read-only',
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        // SHE bind-mounts the persistent sandbox home over /home/agent. Hide
        // the image's /home/agent the same way so an Agent installed only in
        // the image layer is not reported as usable.
        '--tmpfs', '/home/agent:rw,exec,nosuid,size=16m',
        '--entrypoint', 'sh', image, '-lc',
        // Official Debian/Node images reset PATH in /etc/profile for login
        // shells. Re-export the deterministic Agent paths.
        `export HOME=/home/agent; export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/home/agent/.local/bin"; command -v ${binary} >/dev/null 2>&1`,
      ], 60_000)
      return { available: true, ...identity }
    } catch (error) {
      return {
        available: false,
        detail: error instanceof Error ? error.message : String(error),
        ...identity,
      }
    }
  }

  async logs(containerName: string, tail: number): Promise<{ readonly lines: readonly string[]; readonly truncated: boolean }> {
    if (!Number.isSafeInteger(tail) || tail < 1) throw new BrokerError('invalid_request', `invalid log tail: ${tail}`)
    try {
      // Ask for one extra line so `truncated` truthfully reports that older
      // container output exists beyond the requested tail window.
      const { stdout, stderr } = await execFileAsync(this.dockerBin, ['logs', '--tail', String(tail + 1), containerName], {
        timeout: 15_000,
        maxBuffer: 2 * 1024 * 1024,
        encoding: 'utf8',
      })
      const text = `${String(stdout)}${String(stderr)}`.replace(/\r/g, '')
      // Docker's `--tail` counts raw output lines (including blank lines);
      // determine truncation before filtering empty display lines so an empty
      // line inside the returned window cannot hide older container output.
      const rawLines = text.split('\n')
      if (rawLines.at(-1) === '') rawLines.pop()
      const truncated = rawLines.length > tail
      const selected = truncated ? rawLines.slice(-tail) : rawLines
      return { lines: selected.filter(line => line !== ''), truncated }
    } catch (error) {
      throw new BrokerError('docker_failed', `docker logs failed: ${dockerErrorDetail(error)}`)
    }
  }

  async buildImage(spec: DockerImageBuildSpec): Promise<void> {
    const args = [
      'build', '--pull=false', '--network', 'none',
      '-f', spec.dockerfile,
      '-t', spec.tag,
      ...Object.entries(spec.buildArgs ?? {}).flatMap(([key, value]) => ['--build-arg', `${key}=${value}`]),
      spec.contextDir,
    ]
    await this.run(args, 180_000)
  }

  async pull(image: string, onEvent?: (event: SandboxImagePullEvent) => void): Promise<DockerImagePullResult> {
    onEvent?.({ type: 'status', image, stage: 'inspect', message: `checking local image ${image}` })
    try {
      await this.run(['image', 'inspect', image])
      onEvent?.({ type: 'done', image, cached: true })
      return { cached: true }
    } catch {
      // Pull below. The inspect failure is expected for a missing image.
    }
    onEvent?.({ type: 'status', image, stage: 'pull', message: `pulling ${image}` })
    return await new Promise<DockerImagePullResult>((resolvePromise, rejectPromise) => {
      const child = spawn(this.dockerBin, ['pull', image], { stdio: ['ignore', 'pipe', 'pipe'] })
      let settled = false
      let timedOut = false
      let lastLines: string[] = []
      let timer: ReturnType<typeof setTimeout> | undefined
      const settle = (fn: () => void): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        fn()
      }
      const armStallTimer = (): void => {
        if (timer !== undefined) clearTimeout(timer)
        timer = setTimeout(() => {
          timedOut = true
          child.kill('SIGTERM')
          setTimeout(() => child.kill('SIGKILL'), 5_000).unref()
        }, this.pullStallTimeoutMs)
        timer.unref()
      }
      const handleChunk = (chunk: Buffer): void => {
        const lines = chunk.toString('utf8').split(/[\r\n]+/).map(line => line.trim()).filter(Boolean)
        for (const line of lines) {
          lastLines.push(line)
          while (lastLines.length > 40) lastLines.shift()
          onEvent?.({ type: 'progress', image, line })
        }
        armStallTimer()
      }
      armStallTimer()
      child.stdout.on('data', (chunk: Buffer) => handleChunk(chunk))
      child.stderr.on('data', (chunk: Buffer) => handleChunk(chunk))
      child.on('error', error => settle(() => rejectPromise(new BrokerError('docker_failed', `docker pull failed: ${error.message}`))))
      child.on('close', code => settle(() => {
        if (code === 0) {
          onEvent?.({ type: 'done', image, cached: false })
          resolvePromise({ cached: false })
          return
        }
        const reason = timedOut
          ? `docker pull stalled for ${String(this.pullStallTimeoutMs)} ms without progress`
          : `docker pull exited with code ${String(code)}`
        rejectPromise(new BrokerError('docker_failed', `${reason}${lastLines.length === 0 ? '' : `\n${lastLines.slice(-10).join('\n')}`}`))
      }))
    })
  }

  private async ensureImage(image: string): Promise<void> {
    await this.pull(image)
  }

  async health(): Promise<{ ok: boolean; version?: string; detail?: string }> {
    try {
      const version = (await this.run(['version', '--format', '{{.Server.Version}}'])).trim()
      return { ok: true, ...(version === '' ? {} : { version }) }
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) }
    }
  }

  async isRootless(): Promise<boolean> {
    if (this.rootlessCache !== undefined) return this.rootlessCache
    try {
      const raw = (await this.run(['info', '--format', '{{json .SecurityOptions}}'])).trim()
      const options = JSON.parse(raw) as unknown
      this.rootlessCache = Array.isArray(options) && options.some(option => typeof option === 'string' && option.includes('rootless'))
    } catch {
      this.rootlessCache = false
    }
    return this.rootlessCache
  }

  async createNetwork(networkName: string, options: { readonly internal: boolean }): Promise<void> {
    await this.run(['network', 'create', ...(options.internal ? ['--internal'] : []), networkName], 60_000)
  }

  async createContainer(spec: DockerContainerSpec): Promise<void> {
    await this.ensureImage(spec.image)
    await this.run(buildDockerRunArgs(spec))
  }

  async createProxySidecar(spec: DockerProxySidecarSpec): Promise<void> {
    await this.ensureImage(spec.image)
    const rootless = await this.isRootless()
    const userId = process.getuid?.()
    const groupId = process.getgid?.()
    const user = rootless || userId === undefined || groupId === undefined
      ? undefined
      : `${String(userId)}:${String(groupId)}`
    await this.run(buildModelProxySidecarArgs({
      ...spec,
      ...(user === undefined ? {} : { user }),
    }))
  }

  async start(containerName: string): Promise<void> {
    await this.run(['start', containerName])
  }

  async stop(containerName: string): Promise<void> {
    await this.run(['stop', containerName])
  }

  async restart(containerName: string): Promise<void> {
    await this.run(['restart', containerName])
  }

  async removeContainer(containerName: string): Promise<void> {
    await this.run(['rm', '-f', containerName])
  }

  async renameContainer(from: string, to: string): Promise<void> {
    await this.run(['rename', from, to])
  }

  async removeNetwork(networkName: string): Promise<void> {
    await this.run(['network', 'rm', networkName]).catch(() => undefined)
  }

  async networkExists(networkName: string): Promise<boolean> {
    try {
      await this.run(['network', 'inspect', networkName], 15_000)
      return true
    } catch {
      return false
    }
  }

  async inspect(containerName: string): Promise<DockerInspectResult> {
    try {
      // Scope the lookup to containers. Docker permits a network and a
      // container to share a name (SHE uses `she-<sandbox>` for both in
      // model-proxy/egress-proxy modes). Generic `docker inspect` falls back
      // to the network when the container is gone, returning an object with
      // no `State` that used to be misclassified as `unknown`.
      const raw = (await this.run([
        'container', 'inspect', '--format', '{{json .}}', containerName,
      ])).trim()
      const parsed = JSON.parse(raw) as unknown
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { state: 'unknown', detail: 'docker inspect returned an unexpected JSON value' }
      }
      const detail = parsed as {
        Id?: unknown
        Config?: { Image?: unknown; Labels?: unknown }
        State?: DockerState
        NetworkSettings?: { Ports?: Record<string, readonly { HostPort?: string }[] | null> }
      }
      if (typeof detail.State !== 'object' || detail.State === null
        || (typeof detail.State.Running !== 'boolean' && typeof detail.State.Status !== 'string')) {
        return { state: 'unknown', detail: 'docker inspect response did not include container state' }
      }
      if (typeof detail.Id !== 'string' || detail.Id.trim() === '') {
        return { state: 'unknown', detail: 'docker inspect response did not include container id' }
      }
      const state = detail.State
      const image = typeof detail.Config?.Image === 'string' && detail.Config.Image.trim() !== ''
        ? detail.Config.Image.trim()
        : undefined
      const labels: Record<string, string> = {}
      if (typeof detail.Config?.Labels === 'object' && detail.Config.Labels !== null && !Array.isArray(detail.Config.Labels)) {
        for (const [key, value] of Object.entries(detail.Config.Labels as Record<string, unknown>)) {
          if (typeof value === 'string') labels[key] = value
        }
      }
      const imageInfo = {
        ...(image === undefined ? {} : { image }),
        ...(Object.keys(labels).length === 0 ? {} : { labels }),
      }
      const exitCode = typeof state.ExitCode === 'number' && Number.isInteger(state.ExitCode) ? state.ExitCode : undefined
      const stateError = typeof state.Error === 'string' && state.Error !== '' ? state.Error : undefined
      const oomKilled = state.OOMKilled === true
      const publishedPorts: Record<string, number> = {}
      for (const [key, bindings] of Object.entries(detail.NetworkSettings?.Ports ?? {})) {
        const hostPort = Number(bindings?.[0]?.HostPort)
        if (Number.isInteger(hostPort) && hostPort > 0) publishedPorts[key] = hostPort
      }
      const portInfo = Object.keys(publishedPorts).length === 0 ? {} : { publishedPorts }
      if (state.Running === true || state.Status === 'running') {
        const startedAt = parseTimestamp(state.StartedAt)
        return { state: 'running', ...imageInfo, ...(startedAt === undefined ? {} : { startedAt }), ...portInfo }
      }
      return {
        state: 'stopped',
        ...imageInfo,
        ...(state.Status === undefined ? {} : { detail: state.Status }),
        ...(exitCode === undefined ? {} : { exitCode }),
        ...(stateError === undefined ? {} : { error: stateError }),
        ...(oomKilled ? { oomKilled } : {}),
        ...portInfo,
      }
    } catch (error) {
      if (/No such object|No such container/i.test(error instanceof Error ? error.message : String(error))) {
        return { state: 'missing' }
      }
      return { state: 'unknown', detail: error instanceof Error ? error.message : String(error) }
    }
  }

  async exec(containerName: string, request: SandboxExecRequest): Promise<SandboxExecResult> {
    const startedAt = Date.now()
    const cwd = request.cwd ?? '/workspace'
    const timeoutMs = Math.min(Math.max(request.timeoutMs ?? 30_000, 1_000), 300_000)
    const args = [
      'exec',
      '--workdir', cwd,
      ...sandboxEnvironment().flatMap(value => ['--env', value]),
      containerName,
      ...request.command,
    ]
    return await new Promise<SandboxExecResult>(resolvePromise => {
      let stdout = ''
      let stderr = ''
      let truncated = false
      let timedOut = false
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const maxBytes = 256 * 1024
      const append = (current: string, chunk: Buffer): string => {
        if (current.length >= maxBytes) {
          truncated = true
          return current
        }
        const remaining = maxBytes - current.length
        const text = chunk.toString('utf8')
        if (Buffer.byteLength(text) > remaining) {
          truncated = true
          return current + text.slice(0, remaining)
        }
        return current + text
      }
      const finish = (exitCode: number, extraStderr?: string) => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        resolvePromise({
          exitCode,
          stdout,
          stderr: extraStderr === undefined ? stderr : `${stderr}${extraStderr}`,
          truncated,
          timedOut,
          startedAt,
          finishedAt: Date.now(),
        })
      }
      let child
      try {
        child = spawn(this.dockerBin, args, { stdio: [request.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
      } catch (error) {
        finish(127, error instanceof Error ? error.message : String(error))
        return
      }
      timer = setTimeout(() => {
        timedOut = true
        child.kill('SIGKILL')
      }, timeoutMs)
      if (request.stdin !== undefined) {
        child.stdin?.end(request.stdin)
      }
      child.stdout?.on('data', chunk => { stdout = append(stdout, Buffer.from(chunk)) })
      child.stderr?.on('data', chunk => { stderr = append(stderr, Buffer.from(chunk)) })
      child.on('error', error => finish(127, error.message))
      child.on('close', code => finish(code ?? 1))
    })
  }

  async stats(containerName: string): Promise<SandboxStats | undefined> {
    try {
      const raw = (await this.run(['stats', '--no-stream', '--format', '{{json .}}', containerName])).trim()
      if (raw === '') return undefined
      const parsed = JSON.parse(raw) as Record<string, string>
      const cpu = parsed.CPUPerc?.replace('%', '')
      const [memoryUsage, memoryLimit] = (parsed.MemUsage ?? '').split('/').map(item => item.trim())
      const pids = parsed.Pids?.trim()
      const memoryBytes = parseBytes(memoryUsage)
      const memoryLimitBytes = parseBytes(memoryLimit)
      return {
        name: containerName,
        ...(cpu === undefined || !Number.isFinite(Number(cpu)) ? {} : { cpuPercent: Number(cpu) }),
        ...(memoryBytes === undefined ? {} : { memoryBytes }),
        ...(memoryLimitBytes === undefined ? {} : { memoryLimitBytes }),
        ...(pids === undefined || !Number.isFinite(Number(pids)) ? {} : { pids: Number(pids) }),
        collectedAt: Date.now(),
      }
    } catch {
      return undefined
    }
  }
}
