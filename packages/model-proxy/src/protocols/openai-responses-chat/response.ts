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
  }

  finish(): JsonObject {
    if (!this.finished) {
      this.finished = true
      if (this.sink !== undefined) {
        this.ensureCreated()
        for (const item of this.orderedItems) {
          if (item.kind === 'message') this.emitMessageDone(item)
          else this.emitToolDone(item)
        }
        this.writeEvent('response.completed', {
          type: 'response.completed',
          response: this.responseObject('completed', this.completedOutput()),
        })
      }
    }
    return this.responseObject('completed', this.completedOutput())
  }

  /** Emit a Responses `response.failed` event when the upstream SSE reports an error. */
  fail(error: unknown): void {
    if (this.sink === undefined || this.finished) return
    this.finished = true
    this.ensureCreated()
    const message = isObject(error) ? asString(error.message) ?? JSON.stringify(error) : String(error)
    this.writeEvent('response.failed', {
      type: 'response.failed',
      response: {
        ...this.responseObject('failed', []),
        error: { code: 'upstream_error', message },
      },
    })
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

  private responseObject(status: 'in_progress' | 'completed' | 'failed', output: readonly JsonObject[]): JsonObject {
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

  private addToolItem(state: ToolItemState): void {
    state.identity = this.toolNames.get(state.flatName)
    state.added = true
    if (this.sink === undefined) return
    this.ensureCreated()
    this.writeEvent('response.output_item.added', {
      type: 'response.output_item.added',
      output_index: state.outputIndex,
      item: {
        id: state.itemId,
        type: 'function_call',
        status: 'in_progress',
        call_id: state.callId || `call_${String(state.outputIndex)}`,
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
      call_id: item.callId || `call_${String(item.outputIndex)}`,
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
    return [{
      index: nonNegativeInteger(rawChoice.index) ?? 0,
      delta: {
        ...(typeof message.content === 'string' || Array.isArray(message.content) ? { content: message.content } : {}),
        ...(toolCalls === undefined ? {} : { tool_calls: toolCalls }),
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
