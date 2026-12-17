import { describe, expect, it } from 'vitest'
import type { SheClient } from '@she/client'
import type { GatewayTaskEvent } from '@she/protocol'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileGatewayEventCursorStore, SheGatewayBridge, type GatewayAdapter } from '../src/index.js'

async function waitFor(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition timed out')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

describe('SheGatewayBridge event pump', () => {
  it('reconnects with exponential backoff and resumes from the persisted cursor', async () => {
    const delivered: GatewayTaskEvent[] = []
    const savedCursors: string[] = []
    const seenCursors: Array<string | undefined> = []
    let attempt = 0
    const client = {
      async *events(options: { readonly cursor?: string; readonly signal?: AbortSignal }) {
        attempt += 1
        seenCursors.push(options.cursor)
        if (attempt === 1) {
          yield {
            type: 'task' as const,
            event: {
              eventId: 'event-1', sequence: 1, cursor: 'evt:1', emittedAt: 1,
              taskId: 'task-1', topicId: 'topic-1', type: 'task.accepted', taskRef: '1', queuePosition: 1,
            },
          }
          return
        }
        yield {
          type: 'task' as const,
          event: {
            eventId: 'event-2', sequence: 2, cursor: 'evt:2', emittedAt: 2,
            taskId: 'task-1', topicId: 'topic-1', type: 'task.completed',
          },
        }
        await new Promise<void>(resolve => options.signal?.addEventListener('abort', () => resolve(), { once: true }))
      },
    } as unknown as SheClient
    const adapter: GatewayAdapter = {
      descriptor: { adapterId: 'test', displayName: 'Test', version: '1', capabilities: new Set() as never },
      async start() {},
      async render() { return { renderId: 'r', sequence: 1, deliveredAt: 1 } },
      async onTaskEvent(event) { delivered.push(event) },
      async stop() {},
    }
    const bridge = new SheGatewayBridge({
      client,
      adapter,
      reconnect: { initialDelayMs: 25, maxDelayMs: 50 },
      cursorStore: {
        load: () => undefined,
        save: cursor => { savedCursors.push(cursor) },
      },
    })
    await bridge.start()
    try {
      await waitFor(() => delivered.length === 2)
      expect(seenCursors.slice(0, 2)).toEqual([undefined, 'evt:1'])
      expect(savedCursors.slice(0, 2)).toEqual(['evt:1', 'evt:2'])
      expect(bridge.eventPumpState).toBe('connected')
    } finally {
      await bridge.stop()
    }
  })

  it('persists event cursors atomically in a 0600 file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-gateway-cursor-'))
    try {
      const file = join(dir, 'nested', 'events.cursor')
      const store = new FileGatewayEventCursorStore(file)
      expect(store.load()).toBeUndefined()
      store.save('evt:42')
      expect(store.load()).toBe('evt:42')
      expect((await stat(file)).mode & 0o777).toBe(0o600)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

})
