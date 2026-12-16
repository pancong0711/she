/** Per-agent turn serialization/concurrency shared by task execution and inbox delivery. */

interface AgentTurnState {
  running: number
  readonly waiters: (() => void)[]
}

export class AgentTurnCoordinator {
  private readonly states = new Map<string, AgentTurnState>()

  async run<T>(
    agentId: string,
    fn: () => Promise<T>,
    limit: number | (() => Promise<number>) = 1,
  ): Promise<T> {
    const key = agentId.trim()
    if (key === '') throw new Error('agentId must not be empty')
    const release = await this.acquire(key, limit)
    try {
      return await fn()
    } finally {
      release()
    }
  }

  /** Agent ids with at least one in-flight turn (used by Coordinator-switch guards). */
  activeAgentIds(): readonly string[] {
    return [...this.states.entries()]
      .filter(([, state]) => state.running > 0)
      .map(([agentId]) => agentId)
  }

  activeCount(agentId: string): number {
    return this.states.get(agentId.trim())?.running ?? 0
  }

  private async acquire(
    agentId: string,
    limitInput: number | (() => Promise<number>),
  ): Promise<() => void> {
    const state = this.states.get(agentId) ?? { running: 0, waiters: [] }
    this.states.set(agentId, state)
    while (true) {
      const limit = Math.max(1, Math.floor(typeof limitInput === 'number' ? limitInput : await limitInput()))
      if (state.running < limit) {
        state.running += 1
        return () => {
          state.running = Math.max(0, state.running - 1)
          const next = state.waiters.shift()
          if (next !== undefined) next()
          else if (state.running === 0) this.states.delete(agentId)
        }
      }
      await new Promise<void>(resolvePromise => state.waiters.push(resolvePromise))
    }
  }
}
