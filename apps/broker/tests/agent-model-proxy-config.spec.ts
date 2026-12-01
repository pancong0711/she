import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { configureAgentForModelProxy } from '@she/broker'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

async function home(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'she-agent-proxy-config-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  return root
}

describe('agent model proxy config writers', () => {
  it('writes an OpenCode provider without secrets', async () => {
    const root = await home()
    const result = await configureAgentForModelProxy({
      homeRoot: root,
      agentKind: 'opencode',
      endpoint: 'http://she-sbx-model-proxy:8080/v1',
      allowedModels: ['gpt-test', 'gpt-mini'],
    })
    expect(result).toMatchObject({ status: 'configured', agentKind: 'opencode' })
    const parsed = JSON.parse(await readFile(join(root, '.config', 'opencode', 'opencode.jsonc'), 'utf8')) as Record<string, unknown>
    expect(parsed).toMatchObject({
      model: 'she-proxy/gpt-test',
      providers: {
        'she-proxy': {
          env: ['SHE_MODEL_PROXY_API_KEY'],
          package: '@opencode/ai/providers/openai-compatible',
          settings: { baseURL: 'http://she-sbx-model-proxy:8080/v1' },
          models: { 'gpt-test': { name: 'gpt-test' }, 'gpt-mini': { name: 'gpt-mini' } },
        },
      },
    })
    expect(JSON.stringify(parsed)).not.toContain('sk-')
  })

  it('merges OpenCode config and preserves an existing default model and unknown keys', async () => {
    const root = await home()
    const path = join(root, '.config', 'opencode', 'opencode.jsonc')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify({ theme: 'dark', model: 'custom/model', providers: { other: { name: 'Other' } } }), { mode: 0o600 })
    const result = await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'opencode', endpoint: 'http://proxy/v1', allowedModels: ['gpt-test'],
    })
    expect(result).toMatchObject({
      status: 'merged', detail: expect.stringContaining('existing default model custom/model preserved'),
    })
    const parsed = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    expect(parsed).toMatchObject({
      theme: 'dark', model: 'custom/model',
      providers: { other: { name: 'Other' }, 'she-proxy': { name: 'SHE Model Proxy' } },
    })
  })

  it('preserves an existing non-JSON OpenCode config instead of overwriting it', async () => {
    const root = await home()
    const path = join(root, '.config', 'opencode', 'opencode.jsonc')
    await mkdir(dirname(path), { recursive: true })
    const original = '{\n  // user comment\n  "model": "custom/model",\n}\n'
    await writeFile(path, original, { mode: 0o600 })
    const result = await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'opencode', endpoint: 'http://proxy/v1', allowedModels: ['gpt-test'],
    })
    expect(result.status).toBe('preserved')
    expect(await readFile(path, 'utf8')).toBe(original)
  })

  it('merges Qwen modelProviders routes and removes only prior SHE routes', async () => {
    const root = await home()
    const path = join(root, '.qwen', 'settings.json')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify({
      theme: 'dark',
      security: { auth: { selectedType: 'qwen-oauth', other: true } },
      modelProviders: {
        openai: [
          { id: 'user-model', envKey: 'USER_KEY', baseUrl: 'https://user.example/v1' },
          { id: 'old-she-model', envKey: 'SHE_MODEL_PROXY_API_KEY', baseUrl: 'http://old/v1' },
        ],
      },
    }), { mode: 0o600 })
    const result = await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'qwen-code', endpoint: 'http://proxy/v1', allowedModels: ['qwen-test'],
    })
    expect(result.status).toBe('merged')
    const parsed = JSON.parse(await readFile(path, 'utf8')) as Record<string, any>
    expect(parsed.theme).toBe('dark')
    expect(parsed.security.auth).toEqual({ selectedType: 'openai', other: true })
    expect(parsed.modelProviders.openai).toEqual([
      { id: 'user-model', envKey: 'USER_KEY', baseUrl: 'https://user.example/v1' },
      { id: 'qwen-test', name: 'qwen-test', envKey: 'SHE_MODEL_PROXY_API_KEY', baseUrl: 'http://proxy/v1' },
    ])
    expect(parsed.model).toEqual({ name: 'qwen-test' })
  })

  it('skips when models are absent and reports unsupported dsh without writing files', async () => {
    const root = await home()
    await expect(configureAgentForModelProxy({
      homeRoot: root, agentKind: 'opencode', endpoint: 'http://proxy/v1',
    })).resolves.toMatchObject({ status: 'skipped' })
    await expect(configureAgentForModelProxy({
      homeRoot: root, agentKind: 'dsh', endpoint: 'http://proxy/v1', allowedModels: ['deepseek-test'],
    })).resolves.toMatchObject({ status: 'unsupported', agentKind: 'dsh' })
  })
})
