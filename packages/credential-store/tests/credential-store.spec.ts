import { lstat, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FileCredentialStore, defaultCredentialRoot } from '../src/index.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

describe('FileCredentialStore', () => {
  it('stores secrets with private permissions and never exposes them from list()', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-credentials-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const store = new FileCredentialStore(join(root, 'credentials'))
    const metadata = await store.set({ id: 'openai-main', provider: 'openai', label: 'Main', secret: 'sk-test-secret' })
    expect(metadata).toMatchObject({ id: 'openai-main', provider: 'openai', label: 'Main', backend: 'file' })
    expect(await store.list()).toEqual([metadata])
    expect(JSON.stringify(await store.list())).not.toContain('sk-test-secret')
    expect((await store.get('openai-main'))?.secret).toBe('sk-test-secret')
    expect((await lstat(join(root, 'credentials'))).mode & 0o777).toBe(0o700)
    expect((await lstat(join(root, 'credentials', 'openai-main.json'))).mode & 0o777).toBe(0o600)
    expect(await store.remove('openai-main')).toBe(true)
    expect(await store.get('openai-main')).toBeUndefined()
  })

  it('validates ids and rejects symlinked credential files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-credentials-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const store = new FileCredentialStore(root)
    await expect(store.set({ id: '../bad', provider: 'x', secret: 'x' })).rejects.toThrow('credential id')
    await expect(store.set({ id: 'ok', provider: 'x', secret: '' })).rejects.toThrow('secret must not be empty')
    await writeFile(join(root, 'target.json'), JSON.stringify({ schema: 1, id: 'target', provider: 'x', backend: 'file', secret: 's', createdAt: 1, updatedAt: 1 }))
    await symlink(join(root, 'target.json'), join(root, 'linked.json'))
    await expect(store.get('linked')).rejects.toThrow('must not be symlinks')
  })

  it('resolves the default user-scoped path', () => {
    expect(defaultCredentialRoot({ SHE_HOME: '/tmp/she-home' }, '/home/test')).toBe('/tmp/she-home/config/credentials')
    expect(defaultCredentialRoot({ SHE_CREDENTIAL_ROOT: '/tmp/custom' }, '/home/test')).toBe('/tmp/custom')
  })
})
