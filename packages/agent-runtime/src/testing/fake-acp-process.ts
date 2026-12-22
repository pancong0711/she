/** Reusable configurable fake ACP child process for runtime/adapter contract tests. */

import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { AcpProcess, AcpSpawn } from '../acp-transport.js'

export interface FakeAcpProcessOptions {
  readonly sessionIdPrefix?: string
  readonly withPermission?: boolean
  readonly holdPrompt?: boolean
  readonly permissionRequestId?: number
  readonly permissionToolCall?: Readonly<Record<string, unknown>>
  readonly permissionOptions?: readonly Readonly<Record<string, unknown>>[]
  readonly permissionRequestMeta?: Readonly<Record<string, unknown>>
  /** Extra fields for the tool_call update emitted before a permission request. */
  readonly toolCallUpdate?: Readonly<Record<string, unknown>>
  readonly configOptions?: readonly unknown[]
}

export interface FakeActivePrompt {
  readonly id: unknown
  readonly sessionId: string
  readonly params: Record<string, unknown>
}

const DEFAULT_CONFIG_OPTIONS = [
  {
    type: 'select',
    id: 'model',
    name: 'Model',
    category: 'model',
    currentValue: 'provider-a/model-a',
    options: [
      { value: 'provider-a/model-a', name: 'model-a' },
      { value: 'provider-b/model-b', name: 'model-b' },
    ],
  },
]

export class FakeAcpProcess extends EventEmitter implements AcpProcess {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly received: Record<string, unknown>[] = []
  readonly activePrompts = new Map<string, FakeActivePrompt>()
  readonly killSignals: (string | number | undefined)[] = []
  maxConcurrentPrompts = 0
  killed = false
  private readonly options: FakeAcpProcessOptions
  private sessionSequence = 0
  private permissionPromptId: unknown
  private permissionPromptSessionId: string | undefined

  constructor(options: FakeAcpProcessOptions = {}) {
    super()
    this.options = options
    let buffer = ''
    this.stdin.on('data', chunk => {
      buffer += String(chunk)
      while (true) {
        const newline = buffer.indexOf('\n')
        if (newline < 0) break
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line === '') continue
        const message = JSON.parse(line) as Record<string, unknown>
        this.received.push(message)
        this.handle(message)
      }
    })
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killSignals.push(signal)
    this.killed = true
    if (signal === 'SIGKILL' || this.options.holdPrompt !== true) {
      queueMicrotask(() => this.emit('exit', 0, null))
    }
    return true
  }

  send(message: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify(message)}\n`)
  }

  finishPrompt(sessionId: string, stopReason = 'end_turn'): void {
    const active = this.activePrompts.get(sessionId)
    if (active === undefined) return
    this.activePrompts.delete(sessionId)
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: 'completed' } } })
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' } } } })
    this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 42 } } })
    this.send({ jsonrpc: '2.0', id: active.id, result: { stopReason } })
  }

  finishAll(stopReason = 'end_turn'): void {
    for (const sessionId of [...this.activePrompts.keys()]) this.finishPrompt(sessionId, stopReason)
  }

  private configOptions(): readonly unknown[] {
    return this.options.configOptions ?? DEFAULT_CONFIG_OPTIONS
  }

  private nextSessionId(): string {
    this.sessionSequence += 1
    return `${this.options.sessionIdPrefix ?? 'fake-session'}-${String(this.sessionSequence)}`
  }

  private handle(message: Record<string, unknown>): void {
    const method = message.method
    if (method === 'initialize') {
      this.send({
        jsonrpc: '2.0', id: message.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'fake-acp', version: '0.0.1' },
          agentCapabilities: {
            loadSession: true,
            mcpCapabilities: { http: true, sse: true },
            promptCapabilities: { image: true, audio: false, embeddedContext: true },
            sessionCapabilities: { list: {}, resume: {}, close: {} },
          },
        },
      })
      return
    }
    if (method === 'session/new') {
      this.send({ jsonrpc: '2.0', id: message.id, result: { sessionId: this.nextSessionId(), configOptions: this.configOptions() } })
      return
    }
    if (method === 'session/resume' || method === 'session/load') {
      const params = message.params as Record<string, unknown>
      this.send({
        jsonrpc: '2.0',
        id: message.id,
        result: { sessionId: String(params.sessionId), configOptions: this.configOptions() },
      })
      return
    }
    if (method === 'session/close') {
      this.send({ jsonrpc: '2.0', id: message.id, result: {} })
      return
    }
    if (method === 'session/set_config_option') {
      this.send({ jsonrpc: '2.0', id: message.id, result: { configOptions: this.configOptions() } })
      return
    }
    if (method === 'session/prompt') {
      const params = (message.params ?? {}) as Record<string, unknown>
      const sessionId = String(params.sessionId)
      this.activePrompts.set(sessionId, { id: message.id, sessionId, params })
      this.maxConcurrentPrompts = Math.max(this.maxConcurrentPrompts, this.activePrompts.size)
      this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello ' } } } })
      this.send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } } } })
      this.send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            ...(this.options.toolCallUpdate ?? { toolCallId: 'tool-1', title: 'Read', status: 'in_progress' }),
          },
        },
      })
      if (this.options.withPermission === true) {
        const requestId = this.options.permissionRequestId ?? 77
        this.permissionPromptId = message.id
        this.permissionPromptSessionId = sessionId
        this.send({
          jsonrpc: '2.0',
          id: requestId,
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: this.options.permissionToolCall ?? { toolCallId: 'tool-1', title: 'Bash', kind: 'execute' },
            ...(this.options.permissionRequestMeta === undefined ? {} : { _meta: this.options.permissionRequestMeta }),
            options: this.options.permissionOptions ?? [
              { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
            ],
          },
        })
        return
      }
      if (this.options.holdPrompt !== true) this.finishPrompt(sessionId)
      return
    }
    if (method === 'session/cancel') {
      const params = message.params as Record<string, unknown>
      const sessionId = String(params.sessionId)
      const active = this.activePrompts.get(sessionId)
      if (active !== undefined) {
        this.activePrompts.delete(sessionId)
        this.send({ jsonrpc: '2.0', id: active.id, result: { stopReason: 'cancelled' } })
      }
      return
    }
    if (message.id === (this.options.permissionRequestId ?? 77) && message.result !== undefined && this.permissionPromptSessionId !== undefined) {
      this.finishPrompt(this.permissionPromptSessionId)
      this.permissionPromptId = undefined
      this.permissionPromptSessionId = undefined
    }
  }
}

export function fakeAcpSpawn(process: FakeAcpProcess): AcpSpawn {
  return () => process as unknown as AcpProcess
}
