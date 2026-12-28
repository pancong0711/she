/** OpenAI Chat Completions response/stream -> OpenAI Responses API translation. */

import { randomUUID } from 'node:crypto'
import { Transform } from 'node:stream'
import type { ToolNameIdentity } from './request.js'

type JsonObject = Record<string, unknown>

interface MessageItemState {
  readonly kind: 'message'
  readonly outputIndex: number
  readonly itemId: string
  text: string
  added: boolean
}

interface ToolItemState {
  readonly kind: 'function_call'
  readonly outputIndex: number
  readonly itemId: string
  readonly chatIndex: number
  callId: string
  flatName: string
  arguments: string
  emittedArguments: number
  added: boolean
  identity: ToolNameIdentity | undefined
}

type OutputItemState = MessageItemState | ToolItemState

export interface ChatToResponsesTransformOptions {
  readonly toolNames: ReadonlyMap<string, ToolNameIdentity>
  readonly fallbackModel?: string
  /** When provided, translated SSE events are written immediately. */
  readonly sink?: (chunk: string) => void
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function nonNegativeInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  return Math.trunc(value)
}

function contentText(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return undefined
  const texts = value.flatMap(part => {
    if (typeof part === 'string') return [part]
    if (!isObject(part)) return []
    const text = asString(part.text)
    return text === undefined ? [] : [text]
  })
  return texts.length === 0 ? undefined : texts.join('')
}

function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '')}`
}

function convertChatUsage(value: unknown): JsonObject | undefined {
  if (!isObject(value)) return undefined
  const prompt = nonNegativeInteger(value.prompt_tokens) ?? nonNegativeInteger(value.input_tokens)
  const completion = nonNegativeInteger(value.completion_tokens) ?? nonNegativeInteger(value.output_tokens)
  const total = nonNegativeInteger(value.total_tokens)
  if (prompt === undefined && completion === undefined && total === undefined) return undefined
  return {
    input_tokens: prompt ?? 0,
    output_tokens: completion ?? 0,
    total_tokens: total ?? (prompt ?? 0) + (completion ?? 0),
  }
}

function responseIdFromChat(value: string | undefined): string | undefined {
  if (value === undefined || value === '') return undefined
  const suffix = value.replace(/^resp_/, '').replace(/[^A-Za-z0-9._-]/g, '_')
  return `resp_${suffix.slice(0, 96)}`
}

class ChatToResponsesAccumulator {
  private readonly toolNames: ReadonlyMap<string, ToolNameIdentity>
  private readonly fallbackModel: string | undefined
  private readonly sink: ((chunk: string) => void) | undefined
  private readonly orderedItems: OutputItemState[] = []
  private readonly tools = new Map<number, ToolItemState>()
  private message: MessageItemState | undefined
  private nextOutputIndex = 0
  private responseId: string | undefined
  private model: string | undefined
  private createdAt: number | undefined
  private createdEmitted = false
  private finished = false
  private usage: JsonObject | undefined
  private finishReason: string | undefined
  private generatedCallCount = 0
  private terminalResponse: JsonObject | undefined

  constructor(options: ChatToResponsesTransformOptions) {
    this.toolNames = options.toolNames
    this.fallbackModel = options.fallbackModel
    this.sink = options.sink
  }

  processChatChunk(chunk: JsonObject): void {
    this.captureMetadata(chunk)
    const usage = convertChatUsage(chunk.usage)
    if (usage !== undefined) this.usage = usage

    const choices = Array.isArray(chunk.choices) ? chunk.choices : []
    const choice = choices.find(item => isObject(item) && item.index === 0) ?? choices.find(isObject)
    if (!isObject(choice)) return
    const finishReason = asString(choice.finish_reason)
    if (finishReason !== undefined && finishReason.trim() !== '') {
      this.finishReason = finishReason.trim()
    }
    const delta = isObject(choice.delta) ? choice.delta : isObject(choice.message) ? choice.message : undefined
    if (delta === undefined) return

    const text = contentText(delta.content)
    if (text !== undefined && text !== '') this.appendText(text)

    if (Array.isArray(delta.tool_calls)) {
      for (const [position, rawToolCall] of delta.tool_calls.entries()) {
        if (!isObject(rawToolCall)) continue
        const chatIndex = nonNegativeInteger(rawToolCall.index) ?? position
        const state = this.toolState(chatIndex)
        const callId = asString(rawToolCall.id)
        if (callId !== undefined && callId !== '') state.callId = callId
        const fn = isObject(rawToolCall.function) ? rawToolCall.function : undefined
        if (fn !== undefined) {
          const name = asString(fn.name)
          if (name !== undefined && name !== '' && state.flatName === '') state.flatName = name
          const argumentsDelta = asString(fn.arguments)
          if (argumentsDelta !== undefined && argumentsDelta !== '') state.arguments += argumentsDelta
        }
        if (state.flatName !== '') {
          if (!state.added) this.addToolItem(state)
          this.flushToolArgumentsDelta(state)
        }
      }
    }

    // Legacy Chat Completions tool calls use a single top-level
    // `function_call` instead of `tool_calls[]`. Reserve chat index -1 so it
    // cannot collide with modern tool call indexes.
    const legacyFunction = isObject(delta.function_call) ? delta.function_call : undefined
    if (legacyFunction !== undefined) {
      const state = this.toolState(-1)
      const name = asString(legacyFunction.name)
      if (name !== undefined && name !== '' && state.flatName === '') state.flatName = name
      const argumentsDelta = asString(legacyFunction.arguments)
      if (argumentsDelta !== undefined && argumentsDelta !== '') state.arguments += argumentsDelta
      if (state.flatName !== '') {
        if (!state.added) this.addToolItem(state)
        this.flushToolArgumentsDelta(state)
      }
    }
  }

  finish(): JsonObject {
    if (!this.finished) {
      this.finished = true
      const status = this.terminalStatus()
      const response = this.terminalResponseObject(status, this.completedOutput())
      this.terminalResponse = response
      if (this.sink !== undefined) {
        this.ensureCreated()
        for (const item of this.orderedItems) {
          if (item.kind === 'message') this.emitMessageDone(item)
          else this.emitToolDone(item)
        }
        const eventType = status === 'completed'
          ? 'response.completed'
          : status === 'incomplete'
            ? 'response.incomplete'
            : 'response.failed'
        this.writeEvent(eventType, {
          type: eventType,
          response,
        })
      }
    }
    return this.terminalResponse ?? this.terminalResponseObject(this.terminalStatus(), this.completedOutput())
  }

  /** Emit a Responses `response.failed` event when the upstream SSE reports an error. */
  fail(error: unknown): void {
    if (this.sink === undefined || this.finished) return
    this.finished = true
    this.ensureCreated()
    const message = isObject(error) ? asString(error.message) ?? JSON.stringify(error) : String(error)
    const response = {
      ...this.responseObject('failed', []),
      error: { code: 'upstream_error', message },
    }
    this.terminalResponse = response
    this.writeEvent('response.failed', {
      type: 'response.failed',
      response,
    })
  }

  /**
   * Preserve the upstream Chat `finish_reason` semantics instead of reporting
   * every stream as completed. Codex treats `response.completed` as a normal
   * end_turn even when its payload status is incomplete/failed.
   */
  private terminalStatus(): 'completed' | 'incomplete' | 'failed' {
    const reason = this.finishReason?.trim().toLowerCase()
    if (reason === undefined || reason === ''
      || reason === 'stop' || reason === 'tool_calls' || reason === 'function_call') {
      return 'completed'
    }
    if (reason === 'length') return 'incomplete'
    return 'failed'
  }

  private terminalResponseObject(
    status: 'completed' | 'incomplete' | 'failed',
    output: readonly JsonObject[],
  ): JsonObject {
    const response = this.responseObject(status, output)
    if (status === 'incomplete') {
      return {
        ...response,
        incomplete_details: { reason: 'max_output_tokens' },
      }
    }
    if (status === 'failed') {
      const reason = this.finishReason?.trim().toLowerCase() ?? 'unknown'
      return {
        ...response,
        error: reason === 'content_filter'
          ? { code: 'content_filter', message: 'upstream chat completion was blocked by the upstream content filter' }
          : { code: 'upstream_finish_reason', message: `upstream chat completion ended with finish_reason=${reason}` },
      }
    }
    return response
  }

  private captureMetadata(chunk: JsonObject): void {
    if (this.responseId === undefined) {
      const id = asString(chunk.id)
      if (id !== undefined && id !== '') this.responseId = responseIdFromChat(id)
    }
    const model = asString(chunk.model)
    if (model !== undefined && model !== '') this.model = model
    if (this.createdAt === undefined) {
      const created = asFiniteNumber(chunk.created)
      if (created !== undefined) this.createdAt = Math.trunc(created)
    }
  }

  private responseObject(status: 'in_progress' | 'completed' | 'incomplete' | 'failed', output: readonly JsonObject[]): JsonObject {
    const id = this.responseId ?? (this.responseId = newId('resp'))
    return {
      id,
      object: 'response',
      created_at: this.createdAt ?? Math.floor(Date.now() / 1000),
      status,
      model: this.model ?? this.fallbackModel ?? '',
      output,
      ...(this.usage === undefined ? {} : { usage: this.usage }),
    }
  }

  private ensureCreated(): void {
    if (this.createdEmitted) return
    this.createdEmitted = true
    this.writeEvent('response.created', {
      type: 'response.created',
      response: this.responseObject('in_progress', []),
    })
  }

  private writeEvent(type: string, payload: JsonObject): void {
    this.sink?.(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`)
  }

  private appendText(delta: string): void {
    if (this.message === undefined) {
      const item: MessageItemState = {
        kind: 'message',
        outputIndex: this.nextOutputIndex++,
        itemId: newId('msg'),
        text: '',
        added: true,
      }
      this.message = item
      this.orderedItems.push(item)
      if (this.sink !== undefined) {
        this.ensureCreated()
        this.writeEvent('response.output_item.added', {
          type: 'response.output_item.added',
          output_index: item.outputIndex,
          item: { id: item.itemId, type: 'message', status: 'in_progress', role: 'assistant', content: [] },
        })
        this.writeEvent('response.content_part.added', {
          type: 'response.content_part.added',
          item_id: item.itemId,
          output_index: item.outputIndex,
          content_index: 0,
          part: { type: 'output_text', text: '', annotations: [] },
        })
      }
    }
    this.message.text += delta
    if (this.sink !== undefined) {
      this.writeEvent('response.output_text.delta', {
        type: 'response.output_text.delta',
        item_id: this.message.itemId,
        output_index: this.message.outputIndex,
        content_index: 0,
        delta,
      })
    }
  }

  private toolState(chatIndex: number): ToolItemState {
    const existing = this.tools.get(chatIndex)
    if (existing !== undefined) return existing
    const state: ToolItemState = {
      kind: 'function_call',
      outputIndex: this.nextOutputIndex++,
      itemId: newId('fc'),
      chatIndex,
      callId: '',
      flatName: '',
      arguments: '',
      emittedArguments: 0,
      added: false,
      identity: undefined,
    }
    this.tools.set(chatIndex, state)
    this.orderedItems.push(state)
    return state
  }

  private resolvedCallId(state: ToolItemState): string {
    if (state.callId === '') {
      state.callId = `call_generated_${String(this.generatedCallCount)}`
      this.generatedCallCount += 1
    }
    return state.callId
  }

  private addToolItem(state: ToolItemState): void {
    state.identity = this.toolNames.get(state.flatName)
    state.added = true
    const callId = this.resolvedCallId(state)
    if (this.sink === undefined) return
    this.ensureCreated()
    this.writeEvent('response.output_item.added', {
      type: 'response.output_item.added',
      output_index: state.outputIndex,
      item: {
        id: state.itemId,
        type: 'function_call',
        status: 'in_progress',
        call_id: callId,
        name: state.identity?.name ?? state.flatName,
        arguments: '',
        ...(state.identity?.namespace === undefined ? {} : { namespace: state.identity.namespace }),
      },
    })
  }

  private flushToolArgumentsDelta(state: ToolItemState): void {
    if (this.sink === undefined || !state.added) return
    if (state.arguments.length <= state.emittedArguments) return
    const delta = state.arguments.slice(state.emittedArguments)
    state.emittedArguments = state.arguments.length
    this.writeEvent('response.function_call_arguments.delta', {
      type: 'response.function_call_arguments.delta',
      item_id: state.itemId,
      output_index: state.outputIndex,
      delta,
    })
  }

  private completedMessageItem(item: MessageItemState): JsonObject {
    return {
      id: item.itemId,
      type: 'message',
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text: item.text, annotations: [] }],
    }
  }

  private completedToolItem(item: ToolItemState): JsonObject {
    return {
      id: item.itemId,
      type: 'function_call',
      status: 'completed',
      call_id: this.resolvedCallId(item),
      name: item.identity?.name ?? item.flatName,
      arguments: item.arguments,
      ...(item.identity?.namespace === undefined ? {} : { namespace: item.identity.namespace }),
    }
  }

  private completedOutput(): readonly JsonObject[] {
    const output: JsonObject[] = []
    for (const item of this.orderedItems) {
      if (!item.added) continue
      output.push(item.kind === 'message' ? this.completedMessageItem(item) : this.completedToolItem(item))
    }
    return output
  }

  private emitMessageDone(item: MessageItemState): void {
    if (!item.added) return
    this.writeEvent('response.output_text.done', {
      type: 'response.output_text.done',
      item_id: item.itemId,
      output_index: item.outputIndex,
      content_index: 0,
      text: item.text,
    })
    this.writeEvent('response.content_part.done', {
      type: 'response.content_part.done',
      item_id: item.itemId,
      output_index: item.outputIndex,
      content_index: 0,
      part: { type: 'output_text', text: item.text, annotations: [] },
    })
    this.writeEvent('response.output_item.done', {
      type: 'response.output_item.done',
      output_index: item.outputIndex,
      item: this.completedMessageItem(item),
    })
  }

  private emitToolDone(item: ToolItemState): void {
    if (!item.added) return
    this.flushToolArgumentsDelta(item)
    this.writeEvent('response.function_call_arguments.done', {
      type: 'response.function_call_arguments.done',
      item_id: item.itemId,
      output_index: item.outputIndex,
      arguments: item.arguments,
    })
    this.writeEvent('response.output_item.done', {
      type: 'response.output_item.done',
      output_index: item.outputIndex,
      item: this.completedToolItem(item),
    })
  }
}

/** Build a synthetic Chat chunk from a non-streaming Chat completion payload. */
function chatCompletionToChunk(chat: JsonObject): JsonObject {
  const choices = Array.isArray(chat.choices) ? chat.choices : []
  const syntheticChoices = choices.flatMap(rawChoice => {
    if (!isObject(rawChoice)) return []
    const message = isObject(rawChoice.message) ? rawChoice.message : {}
    const toolCalls = Array.isArray(message.tool_calls)
      ? message.tool_calls.flatMap((rawToolCall, index) => {
          if (!isObject(rawToolCall)) return []
          return [{
            ...rawToolCall,
            index: nonNegativeInteger(rawToolCall.index) ?? index,
          }]
        })
      : undefined
    const legacyFunctionCall = isObject(message.function_call) ? message.function_call : undefined
    return [{
      index: nonNegativeInteger(rawChoice.index) ?? 0,
      delta: {
        ...(typeof message.content === 'string' || Array.isArray(message.content) ? { content: message.content } : {}),
        ...(toolCalls === undefined ? {} : { tool_calls: toolCalls }),
        ...(legacyFunctionCall === undefined ? {} : { function_call: legacyFunctionCall }),
      },
      finish_reason: rawChoice.finish_reason,
    }]
  })
  return {
    ...(asString(chat.id) === undefined ? {} : { id: chat.id }),
    ...(asString(chat.model) === undefined ? {} : { model: chat.model }),
    ...(asFiniteNumber(chat.created) === undefined ? {} : { created: chat.created }),
    ...(isObject(chat.usage) ? { usage: chat.usage } : {}),
    choices: syntheticChoices,
  }
}

export interface ChatToResponsesResponseTransformContext {
  readonly requestStream: boolean
  readonly upstreamIsSse: boolean
  readonly toolNames: ReadonlyMap<string, ToolNameIdentity>
  readonly fallbackModel?: string
}

/** Translate a non-streaming Chat completion JSON body into a Responses object. */
export function translateOpenAiChatResponseToResponses(
  chat: JsonObject,
  toolNames: ReadonlyMap<string, ToolNameIdentity>,
  fallbackModel?: string,
): JsonObject {
  const accumulator = new ChatToResponsesAccumulator({
    toolNames,
    ...(fallbackModel === undefined ? {} : { fallbackModel }),
  })
  accumulator.processChatChunk(chatCompletionToChunk(chat))
  return accumulator.finish()
}

/**
 * Create a Transform that accepts either Chat SSE or a complete Chat JSON body
 * and emits either Responses SSE (`requestStream=true`) or Responses JSON.
 */
export function createChatToResponsesResponseTransform(
  context: ChatToResponsesResponseTransformContext,
): Transform {
  let lineBuffer = ''
  let jsonBuffer = ''
  let accumulator: ChatToResponsesAccumulator | undefined
  let finalized = false

  const transform = new Transform({
    transform(chunk: Buffer | string, _encoding, callback) {
      try {
        if (!context.upstreamIsSse) {
          jsonBuffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk
          callback()
          return
        }
        lineBuffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk
        drainLines(false)
        callback()
      } catch (error) {
        callback(error as Error)
      }
    },
    flush(callback) {
      try {
        if (!finalized) {
          if (context.upstreamIsSse) {
            drainLines(true)
          } else {
            processJsonBody()
          }
        }
        if (!finalized) finishAccumulator()
        callback()
      } catch (error) {
        callback(error as Error)
      }
    },
  })

  function state(): ChatToResponsesAccumulator {
    if (accumulator === undefined) {
      accumulator = new ChatToResponsesAccumulator({
        toolNames: context.toolNames,
        ...(context.fallbackModel === undefined ? {} : { fallbackModel: context.fallbackModel }),
        ...(context.requestStream ? { sink: (chunk: string) => transform.push(chunk) } : {}),
      })
    }
    return accumulator
  }

  function finishAccumulator(): void {
    if (finalized) return
    finalized = true
    const response = state().finish()
    if (!context.requestStream) transform.push(JSON.stringify(response))
  }

  function processDataLine(data: string): void {
    if (data === '' || finalized) return
    if (data === '[DONE]') {
      finishAccumulator()
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      return
    }
    if (!isObject(parsed)) return
    if (parsed.error !== undefined && !Array.isArray(parsed.choices)) {
      state().fail(parsed.error)
      finalized = true
      return
    }
    state().processChatChunk(parsed)
  }

  function drainLines(final: boolean): void {
    while (true) {
      const index = lineBuffer.indexOf('\n')
      if (index < 0) break
      let line = lineBuffer.slice(0, index)
      lineBuffer = lineBuffer.slice(index + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (line.startsWith('data:')) processDataLine(line.slice(5).trim())
    }
    if (final && lineBuffer !== '') {
      let line = lineBuffer
      lineBuffer = ''
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (line.startsWith('data:')) processDataLine(line.slice(5).trim())
    }
  }

  function processJsonBody(): void {
    if (jsonBuffer.trim() === '') return
    let parsed: unknown
    try {
      parsed = JSON.parse(jsonBuffer)
    } catch {
      return
    }
    if (!isObject(parsed)) return
    state().processChatChunk(chatCompletionToChunk(parsed))
  }

  return transform
}
