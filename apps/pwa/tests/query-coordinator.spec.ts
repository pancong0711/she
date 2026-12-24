import { describe, expect, it } from 'vitest'
import { QueryCoordinator } from '../src/api/query-coordinator.js'

describe('QueryCoordinator', () => {
  it('defaults to a 5s read TTL and exposes same-generation stale values as explicit fallback', () => {
    let now = 1_000
    const coordinator = new QueryCoordinator({ now: () => now })
    coordinator.set('snapshot', { cursor: 'evt:1' })
    now = 5_999
    expect(coordinator.get('snapshot')).toEqual({ cursor: 'evt:1' })
    now = 6_001
    expect(coordinator.get('snapshot')).toBeUndefined()
    expect(coordinator.getStale('snapshot')).toEqual({ cursor: 'evt:1' })
    coordinator.invalidateAll()
    expect(coordinator.getStale('snapshot')).toBeUndefined()
  })

  it('keeps an ETag validator across TTL expiry for conditional revalidation', () => {
    let now = 1_000
    const coordinator = new QueryCoordinator({ now: () => now })
    coordinator.set('groups', [{ id: 'team-a' }], '"etag-v1"')
    expect(coordinator.getEntry('groups')).toEqual({
      value: [{ id: 'team-a' }],
      etag: '"etag-v1"',
    })
    now = 6_001
    expect(coordinator.getEntry('groups')).toBeUndefined()
    expect(coordinator.getStaleEntry('groups')).toEqual({
      value: [{ id: 'team-a' }],
      etag: '"etag-v1"',
    })
    coordinator.set('groups', [{ id: 'team-a' }, { id: 'team-b' }], '"etag-v2"')
    expect(coordinator.getStaleEntry('groups')).toEqual({
      value: [{ id: 'team-a' }, { id: 'team-b' }],
      etag: '"etag-v2"',
    })
    coordinator.invalidateAll()
    expect(coordinator.getStaleEntry('groups')).toBeUndefined()
  })

  it('evicts the oldest cache entries to keep browser memory bounded', () => {
    const coordinator = new QueryCoordinator({ ttlMs: 10_000, maxEntries: 2, now: () => 1_000 })
    coordinator.set('a', 1)
    coordinator.set('b', 2)
    coordinator.set('c', 3)
    expect(coordinator.size).toBe(2)
    expect(coordinator.get('a')).toBeUndefined()
    expect(coordinator.get('b')).toBe(2)
    expect(coordinator.get('c')).toBe(3)
    coordinator.set('b', 20)
    coordinator.set('d', 4)
    expect(coordinator.get('b')).toBe(20)
    expect(coordinator.get('c')).toBeUndefined()
  })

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
