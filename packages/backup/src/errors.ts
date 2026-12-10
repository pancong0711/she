export class BackupSnapshotError extends Error {
  readonly code: string

  constructor(message: string, code = 'snapshot_error') {
    super(message)
    this.name = 'BackupSnapshotError'
    this.code = code
  }
}
