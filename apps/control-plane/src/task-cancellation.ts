/** In-process cancellation signals for currently executing tasks. */

export class TaskCancellationRegistry {
  private readonly controllers = new Map<string, AbortController>()

  begin(taskId: string): AbortSignal {
    const existing = this.controllers.get(taskId)
    if (existing !== undefined) return existing.signal
    const controller = new AbortController()
    this.controllers.set(taskId, controller)
    return controller.signal
  }

  finish(taskId: string): void {
    this.controllers.delete(taskId)
  }

  cancel(taskId: string, reason = 'task cancelled'): boolean {
    const controller = this.controllers.get(taskId)
    if (controller === undefined) return false
    controller.abort(reason)
    return true
  }

  cancelAll(reason = 'worker stopping'): void {
    for (const controller of this.controllers.values()) controller.abort(reason)
    this.controllers.clear()
  }

  get size(): number {
    return this.controllers.size
  }
}
