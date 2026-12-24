/** Per-agent turn concurrency plus strict per-AgentSession serialization. */

interface TurnState {
  running: number
  readonly waiters: (() => void)[]
}

export type AgentTurnSource = 'task' | 'mailbox' | 'other'

export interface AgentTurnRunOptions {
  /** SHE AgentSession id; when present, the same session is strictly serialized. */
  readonly sessionId?: string
  /** Host task associated with this turn, when known. */
  readonly taskId?: string
  /** Where this turn originated, for runtime observability. */
  readonly source?: AgentTurnSource
}

export interface AgentTurnSnapshot {
  readonly turnId: string
  readonly agentId: string
  readonly sessionId?: string
  readonly taskId?: string
  readonly source: AgentTurnSource
  readonly startedAt: number
  readonly lastEventAt: number
  readonly forcedRelease: boolean
  readonly holdingAgentSlot: boolean
}

interface AgentSlotHandle {
  readonly held: boolean
  release(): void
}

interface SessionTurnSlot {
  readonly sessionId: string
  readonly agentKey: string
  readonly limit: number | (() => Promise<number>)
  agentSlot?: AgentSlotHandle
  readonly turnId: string
  readonly taskId?: string
  readonly source: AgentTurnSource
  readonly startedAt: number
  lastEventAt: number
  forcedRelease: boolean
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
  private nextTurnSequence = 0

  async run<T>(
    agentId: string,
    fn: () => Promise<T>,
    limit: number | (() => Promise<number>) = 1,
    options: AgentTurnRunOptions = {},
  ): Promise<T> {
    const key = agentId.trim()
    if (key === '') throw new Error('agentId must not be empty')
    const sessionKey = options.sessionId?.trim() || undefined
    const taskId = options.taskId?.trim() || undefined
    const source = options.source ?? 'other'
    // Session lock is acquired first so one AgentSession never has two active
    // prompts even when the per-agent concurrency limit is greater than one.
    // Different sessions of the same Agent may still run concurrently up to
    // the Agent limit.
    const sessionMapKey = sessionKey === undefined ? undefined : `session:${sessionKey}`
    const releaseSession = sessionMapKey === undefined
      ? undefined
      : await this.acquire(this.sessionStates, sessionMapKey, 1)
    const now = Date.now()
    const slot: SessionTurnSlot | undefined = sessionKey === undefined || sessionMapKey === undefined
      ? undefined
      : {
          sessionId: sessionKey,
          agentKey: key,
          limit,
          turnId: `turn-${String(++this.nextTurnSequence)}`,
          ...(taskId === undefined ? {} : { taskId }),
          source,
          startedAt: now,
          lastEventAt: now,
          forcedRelease: false,
        }
    if (sessionMapKey !== undefined && slot !== undefined) this.sessionSlots.set(sessionMapKey, slot)
    try {
      const agentSlot = slotHandle(await this.acquire(this.agentStates, key, limit))
      if (slot?.forcedRelease === true) {
        agentSlot.release()
        throw new Error('agent turn was force released before execution started')
      }
      if (slot !== undefined) slot.agentSlot = agentSlot
      try {
        return await fn()
      } finally {
        if (slot !== undefined) {
          // A host force-release may already have detached this slot and
          // released its Agent slot. Only delete the map entry if it is still
          // the same turn; a replacement turn on the same session must survive.
          if (this.sessionSlots.get(sessionMapKey!) === slot) {
            slot.agentSlot?.release()
            delete slot.agentSlot
          } else {
            slot.agentSlot?.release()
          }
        } else {
          agentSlot.release()
        }
      }
    } finally {
      if (sessionMapKey !== undefined) {
        if (this.sessionSlots.get(sessionMapKey) === slot) this.sessionSlots.delete(sessionMapKey)
        releaseSession?.()
      }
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

  /**
   * Host-side fencing for an unresponsive turn: detach the AgentSession lock
   * and its Agent slot so a subsequent task can run without restarting the
   * sandbox. Late output from the stale turn is ignored by the caller's turn
   * fence; the AgentSession row is reconciled by the caller.
   */
  forceReleaseSession(
    sessionId: string,
    expected: { readonly taskId?: string; readonly turnId?: string } = {},
  ): boolean {
    const mapKey = `session:${sessionId.trim()}`
    const slot = this.sessionSlots.get(mapKey)
    if (slot === undefined) return false
    if (expected.taskId !== undefined && slot.taskId !== expected.taskId) return false
    if (expected.turnId !== undefined && slot.turnId !== expected.turnId) return false
    slot.forcedRelease = true
    this.sessionSlots.delete(mapKey)
    slot.agentSlot?.release()
    delete slot.agentSlot
    const state = this.sessionStates.get(mapKey)
    this.sessionStates.delete(mapKey)
    if (state !== undefined) {
      for (const wake of state.waiters.splice(0)) wake()
    }
    return true
  }

  /** Force-release the session lock currently owned by one task, if any. */
  forceReleaseTask(taskId: string): boolean {
    const normalized = taskId.trim()
    if (normalized === '') return false
    for (const slot of this.sessionSlots.values()) {
      if (slot.taskId === normalized) {
        return this.forceReleaseSession(slot.sessionId, { taskId: normalized, turnId: slot.turnId })
      }
    }
    return false
  }

  /** Best-effort activity timestamp update used by runtime observability. */
  noteSessionActivity(sessionId: string, at = Date.now()): void {
    const slot = this.sessionSlots.get(`session:${sessionId.trim()}`)
    if (slot !== undefined) slot.lastEventAt = at
  }

  /** Current active turns for `/status` and runtime diagnostics. */
  activeTurns(): readonly AgentTurnSnapshot[] {
    return [...this.sessionSlots.values()].map(slot => ({
      turnId: slot.turnId,
      agentId: slot.agentKey,
      sessionId: slot.sessionId,
      ...(slot.taskId === undefined ? {} : { taskId: slot.taskId }),
      source: slot.source,
      startedAt: slot.startedAt,
      lastEventAt: slot.lastEventAt,
      forcedRelease: slot.forcedRelease,
      holdingAgentSlot: slot.agentSlot?.held === true,
    }))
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
    while (true) {
      const state = states.get(key) ?? { running: 0, waiters: [] }
      states.set(key, state)
      const limit = Math.max(1, Math.floor(typeof limitInput === 'number' ? limitInput : await limitInput()))
      if (state.running < limit) {
        state.running += 1
        return () => {
          state.running = Math.max(0, state.running - 1)
          const next = state.waiters.shift()
          if (next !== undefined) next()
          else if (state.running === 0 && states.get(key) === state) states.delete(key)
        }
      }
      await new Promise<void>(resolvePromise => state.waiters.push(resolvePromise))
    }
  }
}
