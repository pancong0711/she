/** Shared ACP child-process transport over JSON-RPC/NDJSON stdio. */

import { spawn as nodeSpawn } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { asAcpError, isRecord, objectValue, stringValue } from './acp-protocol.js'
import { redactSensitiveText } from './redaction.js'

const ACP_PROTOCOL_VERSION = 1
const MAX_STDERR_BYTES = 8_192

export interface AcpProcess {
  readonly stdin: Writable
  readonly stdout: Readable
  readonly stderr: Readable
  on(event: 'error', listener: (error: Error) => void): this
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  kill(signal?: NodeJS.Signals | number): boolean
}

export type AcpSpawn = (
  command: string,
  args: readonly string[],
  options: {
    readonly cwd: string
    readonly env: NodeJS.ProcessEnv
    readonly stdio: readonly ['pipe', 'pipe', 'pipe']
  },
) => AcpProcess

interface PendingRequest {
  readonly method: string
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error & { code?: string }) => void
  readonly timer: ReturnType<typeof setTimeout>
}

export interface AcpTransportOptions {
  /** Human-readable prefix used in diagnostics, e.g. `dsh ACP`. */
  readonly label: string
  readonly binaryPath: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env?: NodeJS.ProcessEnv
  readonly controlTimeoutMs: number
  readonly closeTimeoutMs: number
  readonly spawnImpl?: AcpSpawn
  /** Called for JSON-RPC notifications from the child. */
  readonly onNotification: (method: string, params: unknown) => void
  /** Called for JSON-RPC requests initiated by the child. */
  readonly onRequest: (id: string | number | null, method: string, params: unknown) => void
  /** Called after a natural child exit; `detail` is already redacted. */
  readonly onExit: (detail: string) => void
  /** Tokens to scrub from stderr and pending-request errors. */
  readonly getSensitiveTokens?: () => readonly string[]
}

/** Owns child startup, request correlation, NDJSON parsing and shutdown. */
export class AcpProcessTransport {
  private readonly options: AcpTransportOptions
  private child: AcpProcess | undefined
  private initialized = false
  private starting: Promise<void> | undefined
  private nextRequestId = 1
  private stdoutBuffer = ''
  private stderrBuffer = ''
  private currentGeneration = 0
  private readonly pendingRequests = new Map<number, PendingRequest>()

  constructor(options: AcpTransportOptions) {
    this.options = options
  }

  get isRunning(): boolean {
    return this.child !== undefined && this.initialized
  }

  get generation(): number {
    return this.currentGeneration
  }

  ensureStarted(): Promise<void> {
    if (this.isRunning) return Promise.resolve()
    if (this.starting !== undefined) return this.starting
    this.starting = this.start().finally(() => { this.starting = undefined })
    return this.starting
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs = this.options.controlTimeoutMs): Promise<T> {
    return this.ensureStarted().then(async () => await this.requestNow<T>(method, params, timeoutMs))
  }

  notify(method: string, params: unknown): Promise<void> {
    try {
      this.writeMessage({ jsonrpc: '2.0', method, params })
      return Promise.resolve()
    } catch (error) {
      return Promise.reject(asAcpError(error))
    }
  }

  writeMessage(message: unknown): void {
    const child = this.child
    if (child === undefined) throw Object.assign(new Error(`${this.options.label} process is not running`), { code: 'unavailable' })
    child.stdin.write(`${JSON.stringify(message)}\n`)
  }

  async close(): Promise<void> {
    const child = this.child
    this.child = undefined
    this.initialized = false
    this.starting = undefined
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer)
      pending.reject(Object.assign(new Error(`${this.options.label} backend closed`), { code: 'cancelled' }))
    }
    this.pendingRequests.clear()
    if (child === undefined) return
    await new Promise<void>(resolve => {
      let settled = false
      let killTimer: ReturnType<typeof setTimeout> | undefined
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(termTimer)
        if (killTimer !== undefined) clearTimeout(killTimer)
        resolve()
      }
      const termTimer = setTimeout(() => {
        if (settled) return
        try { child.kill('SIGKILL') } catch { finish(); return }
        killTimer = setTimeout(finish, Math.min(1_000, Math.max(100, this.options.closeTimeoutMs)))
      }, this.options.closeTimeoutMs)
      child.once?.('exit', finish)
      try { child.kill('SIGTERM') } catch { finish() }
    })
  }

  private async requestNow<T>(method: string, params: unknown, timeoutMs: number): Promise<T> {
    const child = this.child
    if (child === undefined) {
      throw Object.assign(new Error(`${this.options.label} process is not running`), { code: 'unavailable' })
    }
    const id = this.nextRequestId++
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id)
        reject(Object.assign(new Error(`${this.options.label} request timed out: ${method}`), { code: 'timeout' }))
      }, timeoutMs)
      this.pendingRequests.set(id, {
        method,
        resolve: value => resolve(value as T),
        reject,
        timer,
      })
      try {
        this.writeMessage({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        clearTimeout(timer)
        this.pendingRequests.delete(id)
        reject(asAcpError(error))
      }
    })
  }

  private async start(): Promise<void> {
    const spawnImpl = this.options.spawnImpl ?? ((command, spawnArgs, options) => nodeSpawn(command, [...spawnArgs], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as unknown as AcpProcess)
    let child: AcpProcess
    try {
      child = spawnImpl(this.options.binaryPath, this.options.args, {
        cwd: this.options.cwd,
        env: this.options.env ?? process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      throw Object.assign(
        new Error(error instanceof Error ? error.message : String(error)),
        { code: 'unavailable', retryable: true },
      )
    }
    this.child = child
    this.stdoutBuffer = ''
    this.stderrBuffer = ''
    child.stdout.on('data', chunk => { this.onStdout(String(chunk)) })
    child.stderr.on('data', chunk => {
      this.stderrBuffer = `${this.stderrBuffer}${String(chunk)}`.slice(-MAX_STDERR_BYTES)
    })
    child.on('error', error => { this.onProcessExit(`${this.options.label} process error: ${error.message}`) })
    child.on('exit', (code, signal) => {
      this.onProcessExit(`${this.options.label} exited (code=${String(code)}, signal=${String(signal)})`)
    })
    try {
      await this.requestNow('initialize', {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          auth: { terminal: false },
        },
        clientInfo: { name: 'she-agent-runtime', version: '0.1.0' },
      }, this.options.controlTimeoutMs)
      this.initialized = true
      this.currentGeneration += 1
    } catch (error) {
      if (this.child === child) {
        this.child = undefined
        this.initialized = false
        try { child.kill('SIGTERM') } catch { /* process already exited */ }
      }
      throw error
    }
  }

  private onStdout(chunk: string): void {
    this.stdoutBuffer += chunk
    while (true) {
      const newline = this.stdoutBuffer.indexOf('\n')
      if (newline < 0) break
      const line = this.stdoutBuffer.slice(0, newline).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1)
      if (line === '') continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line) as unknown
      } catch {
        continue
      }
      this.handleMessage(parsed)
    }
  }

  private handleMessage(message: unknown): void {
    if (Array.isArray(message)) {
      for (const item of message) this.handleMessage(item)
      return
    }
    const record = objectValue(message)
    if (record === undefined) return
    const method = stringValue(record.method)
    if (method !== undefined) {
      if (record.id !== undefined && (typeof record.id === 'string' || typeof record.id === 'number' || record.id === null)) {
        this.options.onRequest(record.id, method, record.params)
      } else {
        this.options.onNotification(method, record.params)
      }
      return
    }
    if (typeof record.id !== 'number') return
    const pending = this.pendingRequests.get(record.id)
    if (pending === undefined) return
    clearTimeout(pending.timer)
    this.pendingRequests.delete(record.id)
    if (isRecord(record.error)) {
      const rpcCode = record.error.code
      const code = rpcCode === -32601
        ? 'capability_missing'
        : rpcCode === -32000
          ? 'unauthorized'
          : rpcCode === -32602
            ? 'invalid_request'
            : rpcCode === -32800
              ? 'cancelled'
              : 'unavailable'
      const error = Object.assign(new Error(stringValue(record.error.message) ?? `${this.options.label} ${pending.method} failed`), {
        code,
        data: record.error.data,
      })
      pending.reject(error)
    } else {
      pending.resolve(record.result)
    }
  }

  private onProcessExit(detail: string): void {
    if (this.child === undefined) return
    const tokens = this.options.getSensitiveTokens?.() ?? []
    this.child = undefined
    this.initialized = false
    const redactedDetail = redactSensitiveText(
      this.stderrBuffer.trim() === '' ? detail : `${detail}: ${this.stderrBuffer.trim()}`,
      tokens,
    )
    // Notify the backend before rejecting pending RPCs. The backend can then
    // fence active prompt streams with `runtime_restarted`; rejecting first
    // would enqueue a generic `unavailable` ahead of the restart signal.
    this.options.onExit(redactedDetail)
    for (const [id, pending] of this.pendingRequests) {
      clearTimeout(pending.timer)
      pending.reject(Object.assign(new Error(redactedDetail), { code: 'unavailable' }))
      this.pendingRequests.delete(id)
    }
  }
}
