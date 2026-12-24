import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLivePoller, type LivePollVisibilityTarget } from '../src/live-poll.js'

class FakeVisibility implements LivePollVisibilityTarget {
  visibilityState: string = 'visible'
  private readonly listeners = new Set<() => void>()

  addEventListener(_type: 'visibilitychange', listener: () => void): void {
    this.listeners.add(listener)
  }

  removeEventListener(_type: 'visibilitychange', listener: () => void): void {
    this.listeners.delete(listener)
  }

  set(state: 'visible' | 'hidden'): void {
    this.visibilityState = state
    for (const listener of this.listeners) listener()
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('createLivePoller', () => {
  it('schedules recursively after completion and never overlaps slow runs', async () => {
    vi.useFakeTimers()
    const visibility = new FakeVisibility()
    let runs = 0
    let release: (() => void) | undefined
    const poller = createLivePoller({
      intervalMs: 100,
      visibilityTarget: visibility,
      task: async () => {
        runs += 1
        if (runs === 1) await new Promise<void>(resolve => { release = resolve })
      },
    })
    poller.start()
    await vi.advanceTimersByTimeAsync(100)
    expect(runs).toBe(1)
    await vi.advanceTimersByTimeAsync(500)
    expect(runs).toBe(1)
    release?.()
    await vi.advanceTimersByTimeAsync(100)
    expect(runs).toBe(2)
    poller.stop()
  })

  it('pauses while hidden and refreshes once on visibility restore', async () => {
    vi.useFakeTimers()
    const visibility = new FakeVisibility()
    let runs = 0
    const poller = createLivePoller({
      intervalMs: 100,
      visibilityTarget: visibility,
      task: () => { runs += 1 },
    })
    poller.start()
    await vi.advanceTimersByTimeAsync(100)
    expect(runs).toBe(1)
    visibility.set('hidden')
    await vi.advanceTimersByTimeAsync(500)
    expect(runs).toBe(1)
    visibility.set('visible')
    await Promise.resolve()
    expect(runs).toBe(2)
    poller.stop()
  })

  it('aborts an in-flight read when the page stops for a route switch', async () => {
    let observed: AbortSignal | undefined
    const poller = createLivePoller({
      intervalMs: 1_000,
      visibilityTarget: null,
      task: signal => {
        observed = signal
        return new Promise<void>(resolve => {
          signal.addEventListener('abort', () => resolve(), { once: true })
        })
      },
    })
    poller.start()
    const run = poller.refreshNow()
    await Promise.resolve()
    expect(observed?.aborted).toBe(false)
    poller.stop()
    expect(observed?.aborted).toBe(true)
    await run
  })

  it('runs immediately on refreshNow and swallows errors through onError', async () => {
    const errors: unknown[] = []
    const poller = createLivePoller({
      intervalMs: 10_000,
      visibilityTarget: null,
      task: () => { throw new Error('boom') },
      onError: error => { errors.push(error) },
    })
    poller.start()
    await poller.refreshNow()
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain('boom')
    poller.stop()
  })
})
