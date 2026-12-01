import { lstat, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error dependency-free companion ESM helper
import { defaultCredentialRoot, listCredentials, removeCredential, setCredential } from '../credentials.mjs'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

describe('companion credential store', () => {
  it('stores and lists credentials without exposing secrets', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-companion-creds-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const storeRoot = join(root, 'credentials')
    const metadata = await setCredential(storeRoot, { id: 'openai-main', provider: 'openai', label: 'Main', secret: 'sk-companion-secret' })
    expect(metadata).toMatchObject({ id: 'openai-main', provider: 'openai', label: 'Main', backend: 'file' })
    const listed = await listCredentials(storeRoot)
    expect(listed).toEqual([metadata])
    expect(JSON.stringify(listed)).not.toContain('sk-companion-secret')
    expect((await lstat(storeRoot)).mode & 0o777).toBe(0o700)
    expect((await lstat(join(storeRoot, 'openai-main.json'))).mode & 0o777).toBe(0o600)
    expect(await removeCredential(storeRoot, 'openai-main')).toBe(true)
    expect(await listCredentials(storeRoot)).toEqual([])
  })

  it('resolves a config-root default and validates ids', async () => {
    expect(defaultCredentialRoot('/tmp/config', {})).toBe('/tmp/config/credentials')
    expect(defaultCredentialRoot('/tmp/config', { SHE_CREDENTIAL_ROOT: '/tmp/custom' })).toBe('/tmp/custom')
    await expect(setCredential('/tmp/unused', { id: '../bad', provider: 'x', secret: 'x' })).rejects.toThrow('credential id')
  })
})
