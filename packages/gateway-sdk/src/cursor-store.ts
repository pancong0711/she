/** Durable NDJSON event cursor store for long-running gateway connectors. */

import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'

export interface GatewayEventCursorStore {
  load(): string | undefined | Promise<string | undefined>
  save(cursor: string): void | Promise<void>
}

/** Atomic 0600 file-backed cursor store. Parent directories are created 0700. */
export class FileGatewayEventCursorStore implements GatewayEventCursorStore {
  constructor(readonly filePath: string) {
    if (filePath.trim() === '') throw new Error('gateway event cursor file path must not be empty')
  }

  load(): string | undefined {
    try {
      const value = readFileSync(this.filePath, 'utf8').trim()
      return value === '' ? undefined : value
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  save(cursor: string): void {
    const normalized = cursor.trim()
    if (normalized === '') throw new Error('gateway event cursor must not be empty')
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 })
    chmodSync(dirname(this.filePath), 0o700)
    const temporary = `${this.filePath}.${String(process.pid)}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, `${normalized}\n`, { mode: 0o600, flag: 'wx' })
      chmodSync(temporary, 0o600)
      renameSync(temporary, this.filePath)
      chmodSync(this.filePath, 0o600)
    } finally {
      try {
        unlinkSync(temporary)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  }
}
