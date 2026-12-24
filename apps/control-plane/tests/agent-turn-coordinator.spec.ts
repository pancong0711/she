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

  it('honors a per-agent concurrency limit while preserving the default single-turn behavior', async () => {
    const coordinator = new AgentTurnCoordinator()
    const observed: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>(resolvePromise => { releaseFirst = resolvePromise })
    const first = coordinator.run('agent-a', async () => {
      observed.push('a1-start')
      await firstGate
      observed.push('a1-end')
    }, 2)
    const second = coordinator.run('agent-a', async () => {
      observed.push('a2-start')
    }, 2)
    const third = coordinator.run('agent-a', async () => {
      observed.push('a3-start')
    }, 2)
    await Promise.resolve()
    expect(observed).toEqual(['a1-start', 'a2-start'])
    releaseFirst()
    await Promise.all([first, second])
    await Promise.resolve()
    expect(observed).toContain('a3-start')
    await third
  })

  it('releases only the Agent slot while waiting and reacquires it before resuming the same AgentSession', async () => {
    const coordinator = new AgentTurnCoordinator()
    const observed: string[] = []
    let releaseSecond!: () => void
    let resumeFirst!: () => void
    const secondGate = new Promise<void>(resolvePromise => { releaseSecond = resolvePromise })
    const firstGate = new Promise<void>(resolvePromise => { resumeFirst = resolvePromise })
    const first = coordinator.run('agent-a', async () => {
      observed.push('s1-start')
      await firstGate
      observed.push('s1-resumed')
    }, 1, { sessionId: 'session-1' })
    await new Promise(resolvePromise => setTimeout(resolvePromise, 0))
    expect(coordinator.releaseAgentSlotForSession('session-1')).toBe(true)
    const second = coordinator.run('agent-a', async () => {
      observed.push('s2-start')
      await secondGate
      observed.push('s2-end')
    }, 1, { sessionId: 'session-2' })
    await new Promise(resolvePromise => setTimeout(resolvePromise, 0))
    expect(observed).toEqual(['s1-start', 's2-start'])
    // Reacquiring must wait until the other turn releases the single Agent slot.
    const reacquiring = coordinator.reacquireAgentSlotForSession('session-1', 1)
    await new Promise(resolvePromise => setTimeout(resolvePromise, 0))
    expect(observed).not.toContain('s1-resumed')
    releaseSecond()
    await expect(reacquiring).resolves.toBe(true)
    await second
    resumeFirst()
    await first
    expect(observed).toEqual(['s1-start', 's2-start', 's2-end', 's1-resumed'])
    expect(coordinator.activeCount('agent-a')).toBe(0)
    await expect(coordinator.run('agent-a', async () => 'after')).resolves.toBe('after')
  })

  it('releases the lock after a failed turn', async () => {
    const coordinator = new AgentTurnCoordinator()
    await expect(coordinator.run('agent-a', async () => { throw new Error('boom') })).rejects.toThrow('boom')
    await expect(coordinator.run('agent-a', async () => 'ok')).resolves.toBe('ok')
  })

  it('strictly serializes turns for one AgentSession even when agent concurrency is higher', async () => {
    const coordinator = new AgentTurnCoordinator()
    const observed: string[] = []
    let releaseFirst!: () => void
    const gate = new Promise<void>(resolvePromise => { releaseFirst = resolvePromise })
    const first = coordinator.run('agent-a', async () => {
      observed.push('s1-first-start')
      await gate
      observed.push('s1-first-end')
    }, 2, { sessionId: 'session-1' })
    const second = coordinator.run('agent-a', async () => {
      observed.push('s1-second-start')
    }, 2, { sessionId: 'session-1' })
    await new Promise(resolvePromise => setTimeout(resolvePromise, 0))
    expect(observed).toEqual(['s1-first-start'])
    releaseFirst()
    await Promise.all([first, second])
    expect(observed).toEqual(['s1-first-start', 's1-first-end', 's1-second-start'])
  })

  it('force releases a stuck task turn lock and lets a replacement turn run without stale cleanup deleting it', async () => {
    const coordinator = new AgentTurnCoordinator()
    const observed: string[] = []
    let releaseOld!: () => void
    const oldGate = new Promise<void>(resolvePromise => { releaseOld = resolvePromise })
    const old = coordinator.run('agent-a', async () => {
      observed.push('old-start')
      await oldGate
      observed.push('old-end')
    }, 1, { sessionId: 'session-stuck', taskId: 'task-old', source: 'task' })
    await new Promise(resolvePromise => setTimeout(resolvePromise, 0))
    expect(coordinator.activeTurns()).toMatchObject([{
      agentId: 'agent-a',
      sessionId: 'session-stuck',
      taskId: 'task-old',
      source: 'task',
      forcedRelease: false,
      holdingAgentSlot: true,
    }])
    expect(coordinator.forceReleaseSession('session-stuck', { taskId: 'another-task' })).toBe(false)
    expect(coordinator.forceReleaseTask('task-old')).toBe(true)
    expect(coordinator.forceReleaseTask('task-old')).toBe(false)

    await coordinator.run('agent-a', async () => {
      observed.push('new-start')
    }, 1, { sessionId: 'session-stuck', taskId: 'task-new', source: 'task' })
    expect(observed).toEqual(['old-start', 'new-start'])

    releaseOld()
    await old
    expect(coordinator.activeCount('agent-a')).toBe(0)
    expect(coordinator.activeTurns()).toEqual([])
  })

  it('allows the same agent to run different AgentSessions concurrently up to its limit', async () => {
    const coordinator = new AgentTurnCoordinator()
    const observed: string[] = []
    let releaseA!: () => void
    let releaseB!: () => void
    const gateA = new Promise<void>(resolvePromise => { releaseA = resolvePromise })
    const gateB = new Promise<void>(resolvePromise => { releaseB = resolvePromise })
    const first = coordinator.run('agent-a', async () => {
      observed.push('s1-start')
      await gateA
      observed.push('s1-end')
    }, 2, { sessionId: 'session-1' })
    const second = coordinator.run('agent-a', async () => {
      observed.push('s2-start')
      await gateB
      observed.push('s2-end')
    }, 2, { sessionId: 'session-2' })
    await new Promise(resolvePromise => setTimeout(resolvePromise, 0))
    expect(observed).toEqual(['s1-start', 's2-start'])
    releaseA()
    releaseB()
    await Promise.all([first, second])
    expect(observed).toEqual(['s1-start', 's2-start', 's1-end', 's2-end'])
  })

})
