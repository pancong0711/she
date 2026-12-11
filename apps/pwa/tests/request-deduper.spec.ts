import { describe, expect, it } from 'vitest'
import { RequestDeduper } from '../src/api/request-deduper.js'

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

describe('RequestDeduper', () => {
  it('coalesces identical in-flight reads and allows a later retry', async () => {
    const deduper = new RequestDeduper()
    const first = deferred<string>()
    let calls = 0
    const run = () => deduper.run('same-key', async () => {
      calls += 1
      return await first.promise
    })
    const left = run()
    const right = run()
    expect(calls).toBe(1)
    expect(right).toBe(left)
    first.resolve('ok')
    await expect(left).resolves.toBe('ok')
    expect(deduper.size).toBe(0)
    await expect(deduper.run('same-key', async () => 'second')).resolves.toBe('second')
    expect(calls).toBe(1)
  })

  it('keeps different keys independent and clears pending identities', async () => {
    const deduper = new RequestDeduper()
    const left = deferred<string>()
    const right = deferred<string>()
    const leftRun = deduper.run('left', async () => await left.promise)
    const rightRun = deduper.run('right', async () => await right.promise)
    expect(deduper.size).toBe(2)
    deduper.clear()
    expect(deduper.size).toBe(0)
    left.resolve('left')
    right.resolve('right')
    await expect(Promise.all([leftRun, rightRun])).resolves.toEqual(['left', 'right'])
  })

  it('removes failed requests so callers can retry', async () => {
    const deduper = new RequestDeduper()
    await expect(deduper.run('failure', async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(deduper.size).toBe(0)
    await expect(deduper.run('failure', async () => 'recovered')).resolves.toBe('recovered')
  })
})
