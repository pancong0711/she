/** Reference bridge between a channel adapter and the SHE gateway.v1 client. */

import type { SheClient } from '@she/client'
import type {
  GatewayCommandResult,
  GatewayInboundEvent,
  GatewayInteractionResult,
  GatewayServerEvent,
  GatewayTaskEvent,
  RenderIntent,
  RenderTarget,
} from '@she/protocol'
import type { GatewayAdapter, GatewayInboundSink } from './index.js'
import { FileGatewayEventCursorStore, type GatewayEventCursorStore } from './cursor-store.js'

export interface SheGatewayBridgeOptions {
  readonly client: SheClient
  readonly adapter: GatewayAdapter
  /** Persist the last delivered event cursor across restarts. */
  readonly cursorStore?: GatewayEventCursorStore
  /** Convenience 0600 file-backed cursor store when cursorStore is omitted. */
  readonly cursorFile?: string
  /** Explicit first-connect replay policy when no cursor is available. */
  readonly tail?: 'latest' | 'earliest'
  /** Exponential reconnect backoff for a dropped event stream. */
  readonly reconnect?: {
    readonly initialDelayMs?: number
    readonly maxDelayMs?: number
  }
}

export type GatewayEventPumpState = 'stopped' | 'connecting' | 'connected' | 'reconnecting' | 'error'

/**
 * Connects a channel adapter (feishu4dsh first) to SHE:
 *
 * - forwards inbound slash-command invocations to `SheClient.command()`;
 * - forwards ordinary messages (including optional attachments) to `SheClient.message()`;
 * - forwards card/form interaction responses to `SheClient.interaction()`;
 * - renders immediate semantic RenderIntent results through the adapter;
 * - pumps the server event stream and forwards render/task events;
 * - leaves platform-specific Feishu/card/file handling in the adapter.
 *
 * The bridge does not own or close the client by default.
 */
export class SheGatewayBridge implements GatewayInboundSink {
  private abortController: AbortController | undefined
  private pumpPromise: Promise<void> | undefined
  private started = false
  private lastCursor: string | undefined
  private pumpState: GatewayEventPumpState = 'stopped'
  private lastPumpError: string | undefined
  private readonly cursorStore: GatewayEventCursorStore | undefined

  constructor(private readonly options: SheGatewayBridgeOptions) {
    this.cursorStore = options.cursorStore
      ?? (options.cursorFile === undefined ? undefined : new FileGatewayEventCursorStore(options.cursorFile))
  }

  /** Observable event-pump lifecycle for diagnostics and tests. */
  get eventPumpState(): GatewayEventPumpState {
    return this.pumpState
  }

  get eventPumpError(): string | undefined {
    return this.lastPumpError
  }

  /** Start the channel adapter and event-stream pump. */
  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    this.lastCursor = await this.cursorStore?.load()
    await this.options.adapter.start(this)
    this.abortController = new AbortController()
    this.pumpPromise = this.pumpEvents(this.abortController.signal)
  }

  /** Stop the event pump and channel adapter. The client remains caller-owned. */
  async stop(): Promise<void> {
    if (!this.started) return
    this.started = false
    this.abortController?.abort()
    await this.pumpPromise?.catch(() => undefined)
    await this.options.adapter.stop()
    this.abortController = undefined
    this.pumpPromise = undefined
    this.pumpState = 'stopped'
  }

  async onInbound(event: GatewayInboundEvent): Promise<void> {
    const target = this.targetOf(event)
    try {
      if (event.kind === 'command') {
        const result = await this.options.client.command(event)
        await this.renderCommandResult(target, result)
        return
      }
      if (event.kind === 'interaction') {
        const result = await this.options.client.interaction(event)
        await this.renderInteractionResult(target, result)
        return
      }
      if (event.kind === 'message') {
        const result = await this.options.client.message(event)
        if (!result.accepted) {
          await this.render(target, {
            kind: 'text',
            renderId: `${event.requestId}:rejected`,
            sequence: 1,
            format: 'plain',
            text: `SHE did not accept the message (request ${result.requestId}).`,
          })
        }
        return
      }
      await this.render(target, {
        kind: 'text',
        renderId: `${(event as { readonly requestId?: string }).requestId ?? 'unknown'}:unsupported`,
        sequence: 1,
        format: 'plain',
        text: 'This gateway message type is not supported by SHE v1.',
      })
    } catch (error) {
      await this.render(target, {
        kind: 'text',
        renderId: `${event.requestId}:error`,
        sequence: 1,
        format: 'plain',
        text: `SHE is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      }).catch(() => undefined)
    }
  }

  private async pumpEvents(signal: AbortSignal): Promise<void> {
    const initialDelayMs = Math.max(25, this.options.reconnect?.initialDelayMs ?? 250)
    const maxDelayMs = Math.max(initialDelayMs, this.options.reconnect?.maxDelayMs ?? 10_000)
    let delayMs = initialDelayMs
    let reconnecting = false
    while (!signal.aborted) {
      this.pumpState = reconnecting ? 'reconnecting' : 'connecting'
      try {
        const cursor = this.lastCursor ?? await this.cursorStore?.load()
        for await (const event of this.options.client.events({
          ...(cursor === undefined ? {} : { cursor }),
          ...(cursor === undefined && this.options.tail !== undefined ? { tail: this.options.tail } : {}),
          signal,
        })) {
          this.pumpState = 'connected'
          this.lastPumpError = undefined
          delayMs = initialDelayMs
          if (event.type === 'task' || event.type === 'approval') {
            this.lastCursor = event.event.cursor
            await this.cursorStore?.save(event.event.cursor)
          }
          await this.handleServerEvent(event)
        }
        if (signal.aborted) return
        this.pumpState = 'reconnecting'
        this.lastPumpError = 'event stream closed by server'
      } catch (error) {
        if (signal.aborted) return
        this.pumpState = 'reconnecting'
        this.lastPumpError = error instanceof Error ? error.message : String(error)
      }
      reconnecting = true
      await this.sleep(delayMs, signal)
      delayMs = Math.min(maxDelayMs, delayMs * 2)
    }
    this.pumpState = 'stopped'
  }

  private async sleep(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      timer.unref()
      const onAbort = (): void => {
        clearTimeout(timer)
        resolve()
      }
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  private async handleServerEvent(event: GatewayServerEvent): Promise<void> {
    if (event.type === 'render') {
      await this.options.adapter.render(event.target, event.render)
      return
    }
    if (event.type === 'task') {
      await this.options.adapter.onTaskEvent?.(event.event)
      return
    }
    if (event.type === 'approval') {
      await this.options.adapter.onApprovalEvent?.(event.event)
    }
  }

  private async renderCommandResult(target: RenderTarget, result: GatewayCommandResult): Promise<void> {
    for (const intent of result.commandResult?.renderIntents ?? []) {
      await this.options.adapter.render(target, intent)
    }
  }

  private async renderInteractionResult(target: RenderTarget, result: GatewayInteractionResult): Promise<void> {
    for (const intent of result.commandResult?.renderIntents ?? []) {
      await this.options.adapter.render(target, intent)
    }
  }

  private async render(target: RenderTarget, intent: RenderIntent): Promise<void> {
    await this.options.adapter.render(target, intent)
  }

  private targetOf(event: GatewayInboundEvent): RenderTarget {
    return {
      conversation: event.conversation,
      ...(event.replyTo === undefined ? {} : { replyTo: event.replyTo }),
    }
  }
}

export type { GatewayTaskEvent }
