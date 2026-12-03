/** Per-agent turn serialization shared by task execution and inbox delivery. */

export class AgentTurnCoordinator {
  private readonly tails = new Map<string, Promise<void>>()

  async run<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
    const key = agentId.trim()
    if (key === '') throw new Error('agentId must not be empty')
    const previous = this.tails.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>(resolvePromise => { release = resolvePromise })
    const tail = previous.then(() => gate)
    this.tails.set(key, tail)
    await previous
    try {
      return await fn()
    } finally {
      release()
      if (this.tails.get(key) === tail) this.tails.delete(key)
    }
  }
}
