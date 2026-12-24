/**
 * Cooperative live refresh scheduler.
 *
 * One execution at a time: the next timer is scheduled only after the current
 * task settles. Hidden tabs skip work and refresh once when they become
 * visible again. This replaces overlapping `setInterval` polling loops.
 */

export interface LivePollVisibilityTarget {
  readonly visibilityState: string
  addEventListener(type: 'visibilitychange', listener: () => void): void
  removeEventListener(type: 'visibilitychange', listener: () => void): void
}

export interface LivePollerOptions {
  readonly task: (signal: AbortSignal) => Promise<void> | void
  /** Delay after the previous run settles. */
  readonly intervalMs: number | (() => number)
  readonly isHidden?: () => boolean
  readonly onError?: (error: unknown) => void
  /** Test seam; defaults to the browser document when available. */
  readonly visibilityTarget?: LivePollVisibilityTarget | null
}

export interface LivePoller {
  start(): void
  stop(): void
  /** Run immediately, aborting the pending delay, without overlapping a run. */
  refreshNow(): Promise<void>
  readonly running: boolean
}

function defaultVisibilityTarget(): LivePollVisibilityTarget | null {
  return typeof document === 'undefined' ? null : document
}

export function createLivePoller(options: LivePollerOptions): LivePoller {
  const visibility = options.visibilityTarget === undefined
    ? defaultVisibilityTarget()
    : options.visibilityTarget
  let stopped = true
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight: Promise<void> | undefined
  let runController: AbortController | undefined

  const interval = (): number => {
    const raw = typeof options.intervalMs === 'function' ? options.intervalMs() : options.intervalMs
    return Math.max(10, Number.isFinite(raw) ? Math.trunc(raw) : 1_000)
  }
  const hidden = (): boolean => {
    if (options.isHidden !== undefined) return options.isHidden()
    return visibility?.visibilityState === 'hidden'
  }
  const clearTimer = (): void => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
  }
  const schedule = (delay = interval()): void => {
    clearTimer()
    if (stopped || hidden()) return
    timer = setTimeout(() => {
      timer = undefined
      void run(false)
    }, Math.max(1, delay))
    timer.unref?.()
  }
  const run = (force: boolean): Promise<void> => {
    if (inFlight !== undefined) return inFlight
    if (!force && (stopped || hidden())) {
      schedule()
      return Promise.resolve()
    }
    const controller = new AbortController()
    runController = controller
    const current = Promise.resolve()
      .then(() => options.task(controller.signal))
      .catch(error => {
        if (controller.signal.aborted) return
        try { options.onError?.(error) } catch { /* observers must not stop polling */ }
      })
      .finally(() => {
        if (runController === controller) runController = undefined
        if (inFlight === current) inFlight = undefined
        if (!stopped) schedule()
      })
    inFlight = current
    return current
  }
  const onVisibilityChange = (): void => {
    if (stopped) return
    clearTimer()
    if (hidden()) return
    if (inFlight === undefined) void run(true)
  }

  return {
    get running(): boolean {
      return !stopped
    },
    start(): void {
      if (!stopped) return
      stopped = false
      visibility?.addEventListener('visibilitychange', onVisibilityChange)
      schedule()
    },
    stop(): void {
      if (stopped && timer === undefined) return
      stopped = true
      clearTimer()
      runController?.abort()
      runController = undefined
      visibility?.removeEventListener('visibilitychange', onVisibilityChange)
    },
    refreshNow(): Promise<void> {
      clearTimer()
      return run(true)
    },
  }
}

/** Testable sleep-free visibility helper for manual polling code. */
export function pageIsHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}
