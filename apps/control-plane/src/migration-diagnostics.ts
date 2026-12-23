/** In-process counters used by Topic/Workspace migration diagnostics. */

export class MigrationDiagnostics {
  private readonly counts = new Map<string, number>()

  increment(name: string, by = 1): void {
    if (!Number.isFinite(by) || by === 0) return
    this.counts.set(name, (this.counts.get(name) ?? 0) + by)
  }

  snapshot(): Readonly<Record<string, number>> {
    return Object.fromEntries([...this.counts.entries()].sort(([left], [right]) => left.localeCompare(right)))
  }
}
