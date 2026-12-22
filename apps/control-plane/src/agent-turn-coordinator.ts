/** Per-agent turn concurrency plus strict per-AgentSession serialization. */

interface TurnState {
  running: number
  readonly waiters: (() => void)[]
}

export interface AgentTurnRunOptions {
  /** SHE AgentSession id; when present, the same session is strictly serialized. */
  readonly sessionId?: string
}

interface AgentSlotHandle {
  readonly held: boolean
  release(): void
}

interface SessionTurnSlot {
  readonly agentKey: string
  readonly limit: number | (() => Promise<number>)
  agentSlot?: AgentSlotHandle
}

function slotHandle(releaseAgent: () => void): AgentSlotHandle {
  let held = true
  return {
    get held(): boolean { return held },
    release(): void {
      if (!held) return
      held = false
      releaseAgent()
    },
  }
}

export class AgentTurnCoordinator {
  private readonly agentStates = new Map<string, TurnState>()
  private readonly sessionStates = new Map<string, TurnState>()
  private readonly sessionSlots = new Map<string, SessionTurnSlot>()

  async run<T>(
    agentId: string,
    fn: () => Promise<T>,
    limit: number | (() => Promise<number>) = 1,
    options: AgentTurnRunOptions = {},
  ): Promise<T> {
    const key = agentId.trim()
    if (key === '') throw new Error('agentId must not be empty')
    const sessionKey = options.sessionId?.trim() || undefined
    // Session lock is acquired first so one AgentSession never has two active
    // prompts even when the per-agent concurrency limit is greater than one.
    // Different sessions of the same Agent may still run concurrently up to
    // the Agent limit.
    const sessionMapKey = sessionKey === undefined ? undefined : `session:${sessionKey}`
    const releaseSession = sessionMapKey === undefined
      ? undefined
      : await this.acquire(this.sessionStates, sessionMapKey, 1)
    const slot: SessionTurnSlot | undefined = sessionMapKey === undefined
      ? undefined
      : { agentKey: key, limit }
    if (sessionMapKey !== undefined && slot !== undefined) this.sessionSlots.set(sessionMapKey, slot)
    try {
      const agentSlot = slotHandle(await this.acquire(this.agentStates, key, limit))
      if (slot !== undefined) slot.agentSlot = agentSlot
      try {
        return await fn()
      } finally {
        if (slot !== undefined) {
          // Reacquire may have replaced the handle while this turn waited.
          slot.agentSlot?.release()
          delete slot.agentSlot
        } else {
          agentSlot.release()
        }
      }
    } finally {
      if (sessionMapKey !== undefined) this.sessionSlots.delete(sessionMapKey)
      releaseSession?.()
    }
  }

  /**
   * Release only the per-Agent execution slot while keeping the AgentSession
   * lock. Used while an active prompt waits for an approval; the session stays
   * exclusively owned but other isolated sessions of the same Agent can run.
   */
  releaseAgentSlotForSession(sessionId: string): boolean {
    const slot = this.sessionSlots.get(`session:${sessionId.trim()}`)
    if (slot?.agentSlot === undefined || !slot.agentSlot.held) return false
    slot.agentSlot.release()
    return true
  }

  /**
   * Reacquire the Agent execution slot before replying to a waiting runtime.
   * The AgentSession lock is still held by the original turn, so a second
   * prompt can never start on the same session while this waits.
   */
  async reacquireAgentSlotForSession(
    sessionId: string,
    limit?: number | (() => Promise<number>),
  ): Promise<boolean> {
    const mapKey = `session:${sessionId.trim()}`
    const slot = this.sessionSlots.get(mapKey)
    if (slot === undefined) return false
    if (slot.agentSlot?.held === true) return true
    const acquired = slotHandle(await this.acquire(this.agentStates, slot.agentKey, limit ?? slot.limit))
    if (this.sessionSlots.get(mapKey) !== slot) {
      acquired.release()
      return false
    }
    slot.agentSlot = acquired
    return true
  }

  /** Agent ids with at least one in-flight turn (used by Coordinator-switch guards). */
  activeAgentIds(): readonly string[] {
    return [...this.agentStates.entries()]
      .filter(([, state]) => state.running > 0)
      .map(([agentId]) => agentId)
  }

  activeCount(agentId: string): number {
    return this.agentStates.get(agentId.trim())?.running ?? 0
  }

  private async acquire(
    states: Map<string, TurnState>,
    key: string,
    limitInput: number | (() => Promise<number>),
  ): Promise<() => void> {
    const state = states.get(key) ?? { running: 0, waiters: [] }
    states.set(key, state)
    while (true) {
      const limit = Math.max(1, Math.floor(typeof limitInput === 'number' ? limitInput : await limitInput()))
      if (state.running < limit) {
        state.running += 1
        return () => {
          state.running = Math.max(0, state.running - 1)
          const next = state.waiters.shift()
          if (next !== undefined) next()
          else if (state.running === 0) states.delete(key)
        }
      }
      await new Promise<void>(resolvePromise => state.waiters.push(resolvePromise))
    }
  }
}
