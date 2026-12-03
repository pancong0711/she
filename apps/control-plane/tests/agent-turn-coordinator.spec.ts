import { describe, expect, it } from 'vitest'
import { AgentTurnCoordinator } from '../src/agent-turn-coordinator.js'

describe('AgentTurnCoordinator', () => {
  it('serializes turns for one agent and allows different agents to run independently', async () => {
    const coordinator = new AgentTurnCoordinator()
    const observed: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>(resolvePromise => { releaseFirst = resolvePromise })
    const first = coordinator.run('agent-a', async () => {
      observed.push('a1-start')
      await firstGate
      observed.push('a1-end')
    })
    const second = coordinator.run('agent-a', async () => {
      observed.push('a2-start')
    })
    const other = coordinator.run('agent-b', async () => {
      observed.push('b-start')
    })
    await other
    expect(observed).toEqual(['a1-start', 'b-start'])
    releaseFirst()
    await Promise.all([first, second])
    expect(observed).toEqual(['a1-start', 'b-start', 'a1-end', 'a2-start'])
  })

  it('releases the lock after a failed turn', async () => {
    const coordinator = new AgentTurnCoordinator()
    await expect(coordinator.run('agent-a', async () => { throw new Error('boom') })).rejects.toThrow('boom')
    await expect(coordinator.run('agent-a', async () => 'ok')).resolves.toBe('ok')
  })
})
