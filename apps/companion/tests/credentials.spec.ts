import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error dependency-free companion ESM helper
import { defaultCredentialRoot, listCredentials, mergeAllowedModelsAfterRefresh, refreshCredentialModels, removeCredential, setCredential, updateCredentialMetadata } from '../credentials.mjs'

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
    // The previous allowlist covered every known model, so newly discovered
    // models are included and the sandbox can publish them without a manual edit.
    expect(refreshed?.modelRoute?.allowedModels).toEqual(['gpt-5.1', 'deepseek-chat'])
    expect(JSON.stringify(refreshed)).not.toContain('sk-hidden')
  })

  it('keeps a partial allowlist narrow across model refreshes', () => {
    expect(mergeAllowedModelsAfterRefresh(
      [{ id: 'qwen4-max' }],
      ['qwen4-max'],
      [{ id: 'qwen4-max' }, { id: 'MiniMax/minimax-m4' }],
    )).toEqual(['qwen4-max', 'MiniMax/minimax-m4'])

    expect(mergeAllowedModelsAfterRefresh(
      [{ id: 'qwen4-max' }, { id: 'old-model' }],
      ['qwen4-max'],
      [{ id: 'qwen4-max' }, { id: 'MiniMax/minimax-m4' }],
    )).toEqual(['qwen4-max'])

    expect(mergeAllowedModelsAfterRefresh(
      [{ id: 'qwen4-max' }, { id: 'removed-model' }],
      ['qwen4-max', 'removed-model'],
      [{ id: 'qwen4-max' }, { id: 'MiniMax/minimax-m4' }],
    )).toEqual(['qwen4-max', 'MiniMax/minimax-m4'])

    // An empty array means "no allowlist", not "select all newly discovered".
    expect(mergeAllowedModelsAfterRefresh(
      [{ id: 'qwen4-max' }],
      [],
      [{ id: 'qwen4-max' }, { id: 'MiniMax/minimax-m4' }],
    )).toEqual([])
  })


  it('refreshes Anthropic Messages catalogs with /v1/models, x-api-key and display_name', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-companion-creds-anthropic-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const storeRoot = join(root, 'credentials')
    await setCredential(storeRoot, {
      id: 'anthropic-main',
      provider: 'anthropic',
      secret: 'sk-ant-hidden',
      modelRoute: {
        baseUrl: 'https://api.anthropic.com',
        apiProtocols: ['anthropic-messages'],
        authMode: 'x-api-key',
      },
    })
    const seen: Array<{ url?: string; xApiKey?: string; authorization?: string; anthropicVersion?: string }> = []
    const refreshed = await refreshCredentialModels(storeRoot, 'anthropic-main', async (url, init) => {
      const headers = init?.headers as Headers
      seen.push({
        url: String(url),
        xApiKey: headers.get('x-api-key') ?? undefined,
        authorization: headers.get('authorization') ?? undefined,
        anthropicVersion: headers.get('anthropic-version') ?? undefined,
      })
      return new Response(JSON.stringify({
        data: [{ id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5', type: 'model' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    expect(seen).toEqual([{
      url: 'https://api.anthropic.com/v1/models',
      xApiKey: 'sk-ant-hidden',
      authorization: undefined,
      anthropicVersion: '2023-06-01',
    }])
    expect(refreshed?.modelRoute).toMatchObject({
      apiProtocols: ['anthropic-messages'],
      authMode: 'x-api-key',
      models: [{ id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }],
    })
    expect(JSON.stringify(refreshed)).not.toContain('sk-ant-hidden')

    await setCredential(storeRoot, {
      id: 'anthropic-v1',
      provider: 'anthropic',
      secret: 'sk-ant-v1',
      modelRoute: {
        baseUrl: 'https://gateway.example/v1',
        apiProtocols: ['anthropic-messages'],
        authMode: 'x-api-key',
      },
    })
    const urls: string[] = []
    await refreshCredentialModels(storeRoot, 'anthropic-v1', async (url) => {
      urls.push(String(url))
      return new Response(JSON.stringify({ data: [{ id: 'claude-haiku' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    expect(urls).toEqual(['https://gateway.example/v1/models'])
  })

  it('rejects invalid protocol and auth metadata before writing a credential', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-companion-creds-invalid-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const storeRoot = join(root, 'credentials')
    await expect(setCredential(storeRoot, {
      id: 'bad-duplicate',
      provider: 'openai',
      secret: 'sk-hidden',
      modelRoute: { apiProtocols: ['openai-chat', 'openai-chat'] },
    })).rejects.toThrow(/duplicate protocol/)
    await expect(setCredential(storeRoot, {
      id: 'bad-auth',
      provider: 'anthropic',
      secret: 'sk-hidden',
      modelRoute: { authMode: 'basic' },
    })).rejects.toThrow(/authMode must be one of/)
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

  it('preserves provider route metadata and label when rotating a secret through setCredential', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-companion-creds-rotate-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const storeRoot = join(root, 'credentials')
    await setCredential(storeRoot, {
      id: 'anthropic-main',
      provider: 'anthropic',
      label: 'Production key',
      secret: 'sk-ant-old',
      modelRoute: {
        baseUrl: 'https://api.anthropic.com',
        apiProtocols: ['anthropic-messages'],
        authMode: 'x-api-key',
        models: [{ id: 'claude-sonnet-4-5', efforts: ['high'] }],
        allowedModels: ['claude-sonnet-4-5'],
      },
    })
    const rotated = await setCredential(storeRoot, {
      id: 'anthropic-main',
      provider: 'anthropic',
      secret: 'sk-ant-new',
    })
    expect(rotated).toMatchObject({
      id: 'anthropic-main',
      label: 'Production key',
      modelRoute: {
        baseUrl: 'https://api.anthropic.com',
        apiProtocols: ['anthropic-messages'],
        authMode: 'x-api-key',
        allowedModels: ['claude-sonnet-4-5'],
      },
    })
    const listed = await listCredentials(storeRoot)
    expect(listed[0]?.modelRoute).toEqual(rotated.modelRoute)
    expect(JSON.stringify(listed)).not.toContain('sk-ant-new')
  })
})
