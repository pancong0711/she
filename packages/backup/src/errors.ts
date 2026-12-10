export class BackupSnapshotError extends Error {
  readonly code: string

  constructor(message: string, code = 'snapshot_error') {
    super(message)
    this.name = 'BackupSnapshotError'
    this.code = code
  }
}

export class BackupDomainError extends Error {
  readonly code: 'invalid_request' | 'not_found' | 'conflict' | 'forbidden' | 'unavailable'

  constructor(code: BackupDomainError['code'], message: string) {
    super(message)
    this.name = 'BackupDomainError'
    this.code = code
  }
}
