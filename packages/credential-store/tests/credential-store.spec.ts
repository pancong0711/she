import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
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

  it('repairs OpenCode Go routes that lack the required session header', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-credentials-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const store = new FileCredentialStore(root)
    const created = await store.set({
      id: 'opencode-go-legacy',
      provider: 'opencode-go',
      secret: 'sk-provider-secret',
      modelRoute: {
        baseUrl: 'https://opencode.ai/inference/go/openai/v1',
        upstreamHeaders: { 'x-opencode-session': 'x-opencode-session' },
      },
    })
    expect(created.modelRoute?.upstreamHeaders?.['x-opencode-session']).toMatch(/^[0-9a-f-]{36}$/)
    expect(created.modelRoute?.upstreamHeaders?.['x-opencode-session']).not.toBe('x-opencode-session')
    expect((await store.get('opencode-go-legacy'))?.modelRoute?.upstreamHeaders?.['x-opencode-session'])
      .toBe(created.modelRoute?.upstreamHeaders?.['x-opencode-session'])
    const updated = await store.updateMetadata('opencode-go-legacy', {
      modelRoute: {
        baseUrl: 'https://opencode.ai/inference/go/openai/v1',
        models: [{ id: 'gpt-5.1' }],
      },
    })
    expect(updated?.modelRoute?.upstreamHeaders?.['x-opencode-session']).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('stores provider-route model metadata without exposing the secret', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-credentials-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const store = new FileCredentialStore(root)
    const created = await store.set({
      id: 'opencode-go-main',
      provider: 'opencode-go',
      secret: 'sk-provider-secret',
      modelRoute: {
        baseUrl: 'https://opencode.ai/inference/go/openai/v1',
        upstreamHeaders: { 'x-opencode-session': 'session-1' },
        models: [{ id: 'gpt-5.1', efforts: ['low', 'high'] }],
        allowedModels: ['gpt-5.1'],
      },
    })
    expect(created.modelRoute?.models).toEqual([{ id: 'gpt-5.1', efforts: ['low', 'high'] }])
    const updated = await store.updateMetadata('opencode-go-main', {
      modelRoute: { ...created.modelRoute!, models: [{ id: 'gpt-5.1', name: 'GPT 5.1', efforts: ['high'] }, { id: 'deepseek-chat' }] },
    })
    expect(updated?.modelRoute?.models?.map(model => model.id)).toEqual(['gpt-5.1', 'deepseek-chat'])
    expect(await store.list()).toEqual([updated])
    expect(JSON.stringify(await store.list())).not.toContain('sk-provider-secret')
    expect((await store.get('opencode-go-main'))?.secret).toBe('sk-provider-secret')
  })


  it('persists apiProtocols and authMode and rejects invalid protocol metadata', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-credentials-protocol-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const store = new FileCredentialStore(root)
    const created = await store.set({
      id: 'anthropic-main',
      provider: 'anthropic',
      secret: 'sk-ant-secret',
      modelRoute: {
        baseUrl: 'https://api.anthropic.com',
        apiProtocols: ['anthropic-messages'],
        authMode: 'x-api-key',
        models: [{ id: 'claude-sonnet', name: 'Claude Sonnet' }],
      },
    })
    expect(created.modelRoute).toMatchObject({
      baseUrl: 'https://api.anthropic.com',
      apiProtocols: ['anthropic-messages'],
      authMode: 'x-api-key',
    })
    expect((await store.get('anthropic-main'))?.modelRoute?.apiProtocols).toEqual(['anthropic-messages'])
    expect((await store.list())[0]?.modelRoute?.authMode).toBe('x-api-key')

    await expect(store.set({
      id: 'bad-protocol',
      provider: 'x',
      secret: 's',
      modelRoute: { apiProtocols: [] },
    })).rejects.toThrow(/apiProtocols must contain/)
    await expect(store.set({
      id: 'duplicate-protocol',
      provider: 'x',
      secret: 's',
      modelRoute: { apiProtocols: ['openai-chat', 'openai-chat'] },
    })).rejects.toThrow(/duplicate protocol/)
    await expect(store.set({
      id: 'unknown-protocol',
      provider: 'x',
      secret: 's',
      modelRoute: { apiProtocols: ['unknown' as never] },
    })).rejects.toThrow(/unknown protocol/)
    await expect(store.set({
      id: 'bad-auth-mode',
      provider: 'x',
      secret: 's',
      modelRoute: { authMode: 'basic' as never },
    })).rejects.toThrow(/authMode must be one of/)
  })

  it('encrypts secrets at rest when an encryption key is configured', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-credentials-encrypted-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const store = new FileCredentialStore(root, { encryptionKey: 'unit-test-key' })
    await store.set({ id: 'openai-main', provider: 'openai', secret: 'sk-encrypted-secret' })
    const raw = await readFile(join(root, 'openai-main.json'), 'utf8')
    expect(raw).toContain('enc:v1:')
    expect(raw).not.toContain('sk-encrypted-secret')
    expect((await store.get('openai-main'))?.secret).toBe('sk-encrypted-secret')
    await store.updateMetadata('openai-main', { label: 'Updated' })
    const rawAfterUpdate = await readFile(join(root, 'openai-main.json'), 'utf8')
    expect(rawAfterUpdate).not.toContain('sk-encrypted-secret')
    expect((await store.get('openai-main'))?.secret).toBe('sk-encrypted-secret')
    const wrongKey = new FileCredentialStore(root, { encryptionKey: 'wrong-key' })
    await expect(wrongKey.get('openai-main')).rejects.toThrow(/decryption failed/)
  })

})
