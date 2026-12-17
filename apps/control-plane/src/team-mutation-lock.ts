/** In-process per-Team serialization for Coordinator changes and task delegation. */

export class TeamMutationLock {
  private readonly tails = new Map<string, Promise<void>>()

  async runExclusive<T>(teamGroupId: string, action: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(teamGroupId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>(resolvePromise => { release = resolvePromise })
    const tail = previous.then(() => current)
    this.tails.set(teamGroupId, tail)
    await previous
    try {
      return await action()
    } finally {
      release()
      if (this.tails.get(teamGroupId) === tail) this.tails.delete(teamGroupId)
    }
  }
}
