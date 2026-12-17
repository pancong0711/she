import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error dependency-free companion ESM helper
import { defaultCredentialRoot, listCredentials, refreshCredentialModels, removeCredential, setCredential, updateCredentialMetadata } from '../credentials.mjs'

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

  it('repairs OpenCode Go route headers even when legacy rows have name/value reversed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-companion-creds-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const storeRoot = join(root, 'credentials')
    const created = await setCredential(storeRoot, {
      id: 'opencode-go-legacy',
      provider: 'opencode-go',
      secret: 'sk-hidden',
      modelRoute: {
        baseUrl: 'https://opencode.ai/inference/go/openai/v1',
        upstreamHeaders: { 'x-opencode-session': 'x-opencode-session' },
      },
    })
    const session = created.modelRoute?.upstreamHeaders?.['x-opencode-session']
    expect(session).toMatch(/^[0-9a-f-]{36}$/)
    expect(session).not.toBe('x-opencode-session')
    const listed = await listCredentials(storeRoot)
    expect(listed[0]?.modelRoute?.upstreamHeaders?.['x-opencode-session']).toBe(session)
  })

  it('repairs legacy OpenCode Go route metadata on read', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-companion-creds-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const storeRoot = join(root, 'credentials')
    await setCredential(storeRoot, {
      id: 'opencode-go-read-repair',
      provider: 'opencode-go',
      secret: 'sk-hidden',
      modelRoute: { baseUrl: 'https://opencode.ai/inference/go/openai/v1' },
    })
    const filePath = join(storeRoot, 'opencode-go-read-repair.json')
    const file = JSON.parse(await readFile(filePath, 'utf8'))
    delete file.modelRoute.upstreamHeaders
    await writeFile(filePath, JSON.stringify(file))
    const listed = await listCredentials(storeRoot)
    expect(listed[0]?.modelRoute?.upstreamHeaders?.['x-opencode-session']).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('updates provider-route metadata and refreshes the upstream model catalog without exposing the secret', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-companion-creds-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const storeRoot = join(root, 'credentials')
    await setCredential(storeRoot, {
      id: 'opencode-go-main',
      provider: 'opencode-go',
      secret: 'sk-hidden',
      modelRoute: {
        baseUrl: 'https://opencode.example/v1',
        upstreamHeaders: { 'x-opencode-session': 'session-1' },
        models: [{ id: 'old-model' }],
        allowedModels: ['old-model'],
      },
    })
    const updated = await updateCredentialMetadata(storeRoot, 'opencode-go-main', {
      modelRoute: {
        baseUrl: 'https://opencode.example/v1',
        upstreamHeaders: { 'x-opencode-session': 'session-1' },
        models: [{ id: 'gpt-5.1', efforts: ['low', 'high'] }],
        allowedModels: ['gpt-5.1'],
      },
    })
    expect(updated?.modelRoute?.allowedModels).toEqual(['gpt-5.1'])
    const seen: Array<{ url?: string; authorization?: string; session?: string }> = []
    const refreshed = await refreshCredentialModels(storeRoot, 'opencode-go-main', async (url, init) => {
      seen.push({
        url: String(url),
        authorization: String((init?.headers as Headers).get('authorization')),
        session: String((init?.headers as Headers).get('x-opencode-session')),
      })
      return new Response(JSON.stringify({ data: [{ id: 'gpt-5.1', name: 'GPT 5.1' }, { id: 'deepseek-chat' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    expect(seen).toEqual([{ url: 'https://opencode.example/v1/models', authorization: 'Bearer sk-hidden', session: 'session-1' }])
    expect(refreshed?.modelRoute?.models?.map(model => model.id)).toEqual(['gpt-5.1', 'deepseek-chat'])
    expect(refreshed?.modelRoute?.models?.find(model => model.id === 'gpt-5.1')?.efforts).toEqual(['low', 'high'])
    expect(JSON.stringify(refreshed)).not.toContain('sk-hidden')
  })


  it('encrypts secrets at rest when SHE_CREDENTIAL_ENCRYPTION_KEY is configured', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-companion-creds-encrypted-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const previous = process.env.SHE_CREDENTIAL_ENCRYPTION_KEY
    process.env.SHE_CREDENTIAL_ENCRYPTION_KEY = 'companion-test-key'
    try {
      const storeRoot = join(root, 'credentials')
      await setCredential(storeRoot, { id: 'openai-main', provider: 'openai', secret: 'sk-companion-encrypted' })
      const raw = await readFile(join(storeRoot, 'openai-main.json'), 'utf8')
      expect(raw).toContain('enc:v1:')
      expect(raw).not.toContain('sk-companion-encrypted')
      await updateCredentialMetadata(storeRoot, 'openai-main', { label: 'Updated' })
      expect(await readFile(join(storeRoot, 'openai-main.json'), 'utf8')).not.toContain('sk-companion-encrypted')
      expect(JSON.stringify(await listCredentials(storeRoot))).not.toContain('sk-companion-encrypted')
    } finally {
      if (previous === undefined) delete process.env.SHE_CREDENTIAL_ENCRYPTION_KEY
      else process.env.SHE_CREDENTIAL_ENCRYPTION_KEY = previous
    }
  })

})
