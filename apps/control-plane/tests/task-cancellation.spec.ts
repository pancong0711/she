import { describe, expect, it } from 'vitest'
import { TaskCancellationRegistry } from '../src/task-cancellation.js'

describe('TaskCancellationRegistry', () => {
  it('aborts only the selected running task and cleans up finished tasks', () => {
    const registry = new TaskCancellationRegistry()
    const first = registry.begin('task-1')
    const second = registry.begin('task-2')
    expect(first.aborted).toBe(false)
    expect(second.aborted).toBe(false)
    expect(registry.size).toBe(2)

    expect(registry.cancel('task-1', 'user cancelled')).toBe(true)
    expect(first.aborted).toBe(true)
    expect(first.reason).toBe('user cancelled')
    expect(second.aborted).toBe(false)
    expect(registry.cancel('missing')).toBe(false)

    registry.finish('task-1')
    registry.finish('task-2')
    expect(registry.size).toBe(0)
  })

  it('cancels all tasks when the worker stops', () => {
    const registry = new TaskCancellationRegistry()
    const first = registry.begin('task-1')
    const second = registry.begin('task-2')
    registry.cancelAll('worker stopping')
    expect(first.aborted).toBe(true)
    expect(second.aborted).toBe(true)
    expect(registry.size).toBe(0)
  })
})
