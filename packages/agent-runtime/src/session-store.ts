/** Small durable registry for sidecar-owned runtime session metadata. */

import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

interface SessionStoreFile {
  readonly schema: 1
  readonly sessions: Readonly<Record<string, { readonly updatedAt: number; readonly value: unknown }>>
}

/**
 * Persist non-secret runtime session bookkeeping next to the sandbox agent home.
 *
 * The runtime daemon remains the owner of the actual conversation; this store
 * only lets a restarted sidecar recover the workspace/model metadata needed to
 * call the daemon's resume/load API. Values must never contain credentials.
 */
export class RuntimeSessionStore<T> {
  private readonly records = new Map<string, T>()
  private loadPromise: Promise<void> | undefined
  private writeTail: Promise<void> = Promise.resolve()

  constructor(private readonly path: string | undefined) {}

  private ensureLoaded(): Promise<void> {
    if (this.loadPromise === undefined) {
      this.loadPromise = this.load()
    }
    return this.loadPromise
  }

  private async load(): Promise<void> {
    if (this.path === undefined || this.path.trim() === '') return
    try {
      const parsed = JSON.parse(await readFile(this.path, 'utf8')) as Partial<SessionStoreFile>
      if (parsed.schema !== 1 || typeof parsed.sessions !== 'object' || parsed.sessions === null || Array.isArray(parsed.sessions)) return
      for (const [sessionId, entry] of Object.entries(parsed.sessions)) {
        if (typeof entry === 'object' && entry !== null && 'value' in entry) {
          this.records.set(sessionId, entry.value as T)
        }
      }
    } catch {
      // Missing/corrupt state is non-fatal: the daemon may still own sessions,
      // and new sessions will overwrite the state file with a valid document.
    }
  }

  async get(sessionId: string): Promise<T | undefined> {
    await this.ensureLoaded()
    return this.records.get(sessionId)
  }

  async set(sessionId: string, value: T): Promise<void> {
    await this.ensureLoaded()
    this.records.set(sessionId, value)
    await this.persist()
  }

  async delete(sessionId: string): Promise<void> {
    await this.ensureLoaded()
    if (!this.records.delete(sessionId)) return
    await this.persist()
  }

  private async persist(): Promise<void> {
    const path = this.path
    if (path === undefined || path.trim() === '') return
    const operation = this.writeTail.then(async () => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      const sessions = Object.fromEntries([...this.records.entries()].map(([sessionId, value]) => [
        sessionId,
        { updatedAt: Date.now(), value },
      ]))
      const body: SessionStoreFile = { schema: 1, sessions }
      const temporary = `${path}.${String(process.pid)}.${Date.now()}.tmp`
      try {
        await writeFile(temporary, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
        await rename(temporary, path)
        await chmod(path, 0o600)
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined)
      }
    })
    this.writeTail = operation.catch(() => undefined)
    await operation
  }
}
