import { describe, expect, it } from 'vitest'
import { QueryCoordinator } from '../src/api/query-coordinator.js'

describe('QueryCoordinator', () => {
  it('caches fresh reads, invalidates on mutation and blocks new reads behind in-flight mutations', async () => {
    let now = 1_000
    const coordinator = new QueryCoordinator({ ttlMs: 500, now: () => now })
    coordinator.set('key', { value: 1 })
    expect(coordinator.get<{ value: number }>('key')).toEqual({ value: 1 })
    now = 1_501
    expect(coordinator.get('key')).toBeUndefined()

    coordinator.set('key', { value: 2 })
    const endMutation = coordinator.beginMutation()
    let readStarted = false
    const pendingRead = coordinator.waitForMutations().then(() => { readStarted = true })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(readStarted).toBe(false)
    endMutation()
    await pendingRead
    expect(readStarted).toBe(true)
    expect(coordinator.get('key')).toBeUndefined()
  })
})
