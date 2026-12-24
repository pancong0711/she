/** DeepSeek Harness (dsh) implementation of the SHE AgentAdapter contract. */

import { randomUUID } from 'node:crypto'
import type { AgentAdapter } from '@she/agent-sdk'
import type {
  AgentAdapterDescriptor,
  AgentEvent,
  AgentEventEnvelope,
  AgentHealth,
  AgentPromptRequest,
  AgentSessionRef,
  AgentSessionSpec,
  AgentSessionStatus,
  SandboxExecResult,
  SheError,
} from '@she/protocol'
import { makeCapabilitySet, sheError } from '@she/protocol'

export interface DshExecRequest {
  readonly command: readonly string[]
  readonly cwd: string
  readonly timeoutMs: number
  readonly stdin?: string
}

export type DshExec = (request: DshExecRequest) => Promise<SandboxExecResult>

export interface DshAgentAdapterOptions {
  readonly exec: DshExec
  readonly binaryPath?: string
  readonly promptTimeoutMs?: number
  readonly maxPromptBytes?: number
  /**
   * Additional absolute directories dsh may write under `workspace-write`.
   * SHE sandboxes mount the writable handoff directory at `/outbox` and
   * broker-managed shared folders under `/shared`; without an explicit grant
   * dsh's Landlock/bwrap file sandbox fences writes to the session workspace
   * and rejects those bind mounts with EACCES even when Docker mounts them rw.
   */
  readonly additionalWritableRoots?: readonly string[]
}

const ANSI_ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/g

function cleanOutput(value: string): string {
  return value.replace(ANSI_ESCAPE, '').replace(/\r/g, '').trim()
}

function toSheError(error: unknown): SheError {
  return sheError('unavailable', error instanceof Error ? error.message : String(error), { retryable: true })
}

/**
 * dsh command-runtime adapter.
 *
 * `dsh --profile headless "<job>"` is a one-shot persisted session: it prints
 * the final answer and exits. The SHE session remains a logical grouping, but
 * the current dsh headless entrypoint does not expose native resume semantics.
 */
export class DshAgentAdapter implements AgentAdapter {
  readonly descriptor: AgentAdapterDescriptor = {
    adapterId: 'dsh',
    displayName: 'dsh',
    version: '0.1.0',
    capabilities: makeCapabilitySet([
      'agent.session.create',
      'agent.session.resume',
      'agent.session.dispose',
      'agent.prompt',
      'agent.event.stream',
      'agent.status',
      'agent.health',
    ]),
  }

  private readonly exec: DshExec
  private readonly binaryPath: string
  private readonly promptTimeoutMs: number
  private readonly maxPromptBytes: number
  private readonly additionalWritableRoots: readonly string[]
  private readonly sessions = new Map<string, { readonly workspacePath: string; state: AgentSessionStatus['state'] }>()

  constructor(options: DshAgentAdapterOptions) {
    this.exec = options.exec
    this.binaryPath = options.binaryPath ?? '/home/agent/.local/bin/dsh'
    this.promptTimeoutMs = options.promptTimeoutMs ?? 30 * 60_000
    this.maxPromptBytes = options.maxPromptBytes ?? 1024 * 1024
    const roots = options.additionalWritableRoots ?? ['/outbox']
    for (const root of roots) {
      if (!root.startsWith('/') || root.includes('\0')) {
        throw new Error('dsh additionalWritableRoots must be absolute paths without NUL bytes')
      }
    }
    this.additionalWritableRoots = [...new Set(roots)]
  }

  async health(): Promise<AgentHealth> {
    try {
      const result = await this.exec({
        command: ['sh', '-lc', 'export HOME=/home/agent; export PATH="/home/agent/.local/bin:$PATH"; test -x "$1" && "$1" --version', 'she-dsh', this.binaryPath],
        cwd: '/workspace',
        timeoutMs: 15_000,
      })
      if (result.exitCode !== 0) {
        return {
          adapterId: this.descriptor.adapterId,
          ok: false,
          detail: result.stderr.trim() || `dsh --version exited ${String(result.exitCode)}`,
          checkedAt: Date.now(),
        }
      }
      return {
        adapterId: this.descriptor.adapterId,
        ok: true,
        ...(result.stdout.trim() === '' ? {} : { version: result.stdout.trim().split('\n')[0] }),
        checkedAt: Date.now(),
      }
    } catch (error) {
      return {
        adapterId: this.descriptor.adapterId,
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
        checkedAt: Date.now(),
      }
    }
  }

  async createSession(spec: AgentSessionSpec): Promise<AgentSessionRef> {
    const sessionId = randomUUID()
    this.sessions.set(sessionId, { workspacePath: spec.workspace.path ?? '/workspace', state: 'ready' })
    return {
      adapterId: this.descriptor.adapterId,
      sessionId,
      sessionKey: spec.sessionKey,
      workspace: spec.workspace,
      createdAt: Date.now(),
    }
  }

  async resumeSession(sessionId: string): Promise<AgentSessionRef> {
    const state = this.sessions.get(sessionId)
    if (state === undefined) this.sessions.set(sessionId, { workspacePath: '/workspace', state: 'idle' })
    return {
      adapterId: this.descriptor.adapterId,
      sessionId,
      sessionKey: sessionId,
      workspace: { key: sessionId, path: this.sessions.get(sessionId)?.workspacePath ?? '/workspace' },
      createdAt: Date.now(),
    }
  }

  async *prompt(input: AgentPromptRequest): AsyncIterable<AgentEventEnvelope> {
    let sequence = 0
    const envelope = (event: AgentEvent): AgentEventEnvelope => {
      sequence += 1
      return { eventId: randomUUID(), sessionId: input.sessionId, sequence, emittedAt: Date.now(), event }
    }
    const state = this.sessions.get(input.sessionId) ?? { workspacePath: '/workspace', state: 'idle' as const }
    this.sessions.set(input.sessionId, state)
    if (input.signal?.aborted === true) {
      yield envelope({ kind: 'turn-end', reason: 'cancelled', detail: 'prompt was cancelled by the caller' })
      return
    }
    if (Buffer.byteLength(input.text) > this.maxPromptBytes) {
      const error = sheError('invalid_request', `dsh prompt exceeds ${String(this.maxPromptBytes)} bytes`, { retryable: false })
      yield envelope({ kind: 'error', error })
      yield envelope({ kind: 'turn-end', reason: 'error', detail: error.message })
      return
    }
    const promptFile = `/tmp/she-dsh-prompt-${randomUUID()}.txt`
    state.state = 'busy'
    try {
      const write = await this.exec({
        command: ['sh', '-lc', 'umask 077; cat > "$1"', 'she-dsh', promptFile],
        cwd: state.workspacePath,
        timeoutMs: 5_000,
        stdin: input.text,
      })
      if (write.exitCode !== 0) throw new Error(write.stderr.trim() || `failed to stage dsh prompt: exit ${String(write.exitCode)}`)
      const writableArgs = this.additionalWritableRoots.flatMap(root => ['--add-dir', root])
      const result = await this.exec({
        command: [
          'sh', '-lc',
          'export HOME=/home/agent; export PATH="/home/agent/.local/bin:$PATH"; prompt_file="$1"; binary="$2"; shift 2; "$binary" --profile headless "$@" "$(cat "$prompt_file")"; code=$?; rm -f "$prompt_file"; exit $code',
          'she-dsh', promptFile, this.binaryPath, ...writableArgs,
        ],
        cwd: state.workspacePath,
        timeoutMs: this.promptTimeoutMs,
      })
      const text = cleanOutput(result.stdout)
      if (result.timedOut) {
        const error = sheError('timeout', 'dsh headless prompt timed out', { retryable: true })
        yield envelope({ kind: 'error', error })
        yield envelope({ kind: 'turn-end', reason: 'error', detail: error.message })
        state.state = 'failed'
        return
      }
      if (result.exitCode !== 0) {
        const error = sheError('unavailable', cleanOutput(result.stderr) || `dsh exited ${String(result.exitCode)}`, { retryable: true })
        yield envelope({ kind: 'error', error })
        yield envelope({ kind: 'turn-end', reason: 'error', detail: error.message })
        state.state = 'failed'
        return
      }
      if (text !== '') yield envelope({ kind: 'text-delta', text })
      yield envelope({ kind: 'turn-end', reason: 'completed' })
      state.state = 'idle'
    } catch (error) {
      const mapped = toSheError(error)
      yield envelope({ kind: 'error', error: mapped })
      yield envelope({ kind: 'turn-end', reason: 'error', detail: mapped.message })
      state.state = 'failed'
    } finally {
      await this.exec({
        command: ['sh', '-lc', 'rm -f "$1"', 'she-dsh', promptFile],
        cwd: state.workspacePath,
        timeoutMs: 5_000,
      }).catch(() => undefined)
    }
  }

  async cancel(_sessionId: string, _reason?: string): Promise<void> {
    // One-shot broker exec does not expose a kill handle yet.
  }

  async status(sessionId: string): Promise<AgentSessionStatus> {
    return { sessionId, state: this.sessions.get(sessionId)?.state ?? 'idle' }
  }

  async dispose(sessionId: string): Promise<void> {
    const state = this.sessions.get(sessionId)
    if (state !== undefined) state.state = 'closed'
  }
}


export * from './backend.js'
export * from './mode-backend.js'
export * from './runtime-sidecar.js'
export * from './patch-paths.js'
export * from './mcp-server.js'
