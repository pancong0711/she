import { describe, expect, it } from 'vitest'
import { TeamMutationLock } from '../src/team-mutation-lock.js'

describe('TeamMutationLock', () => {
  it('serializes mutations for the same TeamGroup', async () => {
    const lock = new TeamMutationLock()
    const order: string[] = []
    let release!: () => void
    const first = lock.runExclusive('team-a', async () => {
      order.push('first:start')
      await new Promise<void>(resolvePromise => { release = resolvePromise })
      order.push('first:end')
    })
    const second = lock.runExclusive('team-a', async () => {
      order.push('second:start')
      order.push('second:end')
    })
    await Promise.resolve()
    expect(order).toEqual(['first:start'])
    release()
    await Promise.all([first, second])
    expect(order).toEqual(['first:start', 'first:end', 'second:start', 'second:end'])
  })

  it('does not block different TeamGroups', async () => {
    const lock = new TeamMutationLock()
    const completed: string[] = []
    await Promise.all([
      lock.runExclusive('team-a', async () => { completed.push('a') }),
      lock.runExclusive('team-b', async () => { completed.push('b') }),
    ])
    expect(completed.sort()).toEqual(['a', 'b'])
  })
})
