import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { configureAgentForModelProxy } from '@she/broker'
import { parse as parseYaml } from 'yaml'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

async function home(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'she-agent-proxy-config-'))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  return root
}

function stripJsoncForTest(source: string): string {
  let output = ''
  let inString = false
  let escaped = false
  let lineComment = false
  let blockComment = false
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] ?? ''
    const next = source[index + 1] ?? ''
    if (lineComment) {
      if (character === '\n') {
        lineComment = false
        output += character
      } else {
        output += ' '
      }
      continue
    }
    if (blockComment) {
      if (character === '*' && next === '/') {
        blockComment = false
        output += '  '
        index += 1
      } else {
        output += character === '\n' ? '\n' : ' '
      }
      continue
    }
    if (inString) {
      output += character
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') {
      inString = true
      output += character
      continue
    }
    if (character === '/' && next === '/') {
      lineComment = true
      output += '  '
      index += 1
      continue
    }
    if (character === '/' && next === '*') {
      blockComment = true
      output += '  '
      index += 1
      continue
    }
    output += character
  }
  return output.replace(/,(\s*[}\]])/g, '$1')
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

  it('merges JSONC with comments and trailing commas while preserving user fields', async () => {
    const root = await home()
    const path = join(root, '.config', 'opencode', 'opencode.jsonc')
    await mkdir(dirname(path), { recursive: true })
    const original = `{
  // user comment
  "theme": "dark",
  "model": "custom/model",
  "providers": {
    // existing provider
    "other": { "name": "Other" },
  },
}
`
    await writeFile(path, original, { mode: 0o600 })
    const result = await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'opencode', endpoint: 'http://proxy/v1', allowedModels: ['gpt-test'],
    })
    expect(result).toMatchObject({
      status: 'merged', detail: expect.stringContaining('existing default model custom/model preserved'),
    })
    const text = await readFile(path, 'utf8')
    expect(text).toContain('// user comment')
    expect(text).toContain('// existing provider')
    expect(text).toContain('"theme": "dark"')
    expect(text).toContain('"she-proxy"')
    const parsed = JSON.parse(stripJsoncForTest(text)) as Record<string, any>
    expect(parsed).toMatchObject({
      theme: 'dark', model: 'custom/model',
      providers: {
        other: { name: 'Other' },
        'she-proxy': {
          env: ['SHE_MODEL_PROXY_API_KEY'],
          settings: { baseURL: 'http://proxy/v1' },
          models: { 'gpt-test': { name: 'gpt-test' } },
        },
      },
    })

    const second = await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'opencode', endpoint: 'http://proxy/v2', allowedModels: ['gpt-test', 'gpt-mini'],
    })
    expect(second.status).toBe('merged')
    const secondText = await readFile(path, 'utf8')
    expect(secondText).toContain('// user comment')
    expect(secondText).toContain('http://proxy/v2')
    expect(secondText).toContain('gpt-mini')
  })

  it('adds project providers and managed model to sparse JSONC config', async () => {
    const root = await home()
    const path = join(root, '.config', 'opencode', 'opencode.jsonc')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `{
  // sparse config
  "theme": "light"
}
`, { mode: 0o600 })
    const result = await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'opencode', endpoint: 'http://proxy/v1', allowedModels: ['gpt-test'],
    })
    expect(result.status).toBe('merged')
    const text = await readFile(path, 'utf8')
    expect(text).toContain('// sparse config')
    const parsed = JSON.parse(stripJsoncForTest(text)) as Record<string, any>
    expect(parsed.theme).toBe('light')
    expect(parsed.model).toBe('she-proxy/gpt-test')
    expect(parsed.providers['she-proxy'].settings.baseURL).toBe('http://proxy/v1')
  })

  it('preserves malformed OpenCode JSONC instead of overwriting it', async () => {
    const root = await home()
    const path = join(root, '.config', 'opencode', 'opencode.jsonc')
    await mkdir(dirname(path), { recursive: true })
    const original = '{\n  // user comment\n  "providers": {\n'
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

  it('treats qwen-code-0 and qwen-code as the same reviewed Qwen config writer', async () => {
    const root = await home()
    const result = await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'qwen-code-0', endpoint: 'http://proxy/v1', allowedModels: ['qwen-test'],
    })
    expect(result).toMatchObject({ status: 'configured', agentKind: 'qwen', path: join(root, '.qwen', 'settings.json') })
    const parsed = JSON.parse(await readFile(join(root, '.qwen', 'settings.json'), 'utf8')) as Record<string, any>
    expect(parsed.modelProviders.openai).toEqual([
      { id: 'qwen-test', name: 'qwen-test', envKey: 'SHE_MODEL_PROXY_API_KEY', baseUrl: 'http://proxy/v1' },
    ])
    expect(parsed.security.auth.selectedType).toBe('openai')
  })

  it('skips when models are absent', async () => {
    const root = await home()
    await expect(configureAgentForModelProxy({
      homeRoot: root, agentKind: 'opencode', endpoint: 'http://proxy/v1',
    })).resolves.toMatchObject({ status: 'skipped' })
    await expect(configureAgentForModelProxy({
      homeRoot: root, agentKind: 'dsh', endpoint: 'http://proxy/v1',
    })).resolves.toMatchObject({ status: 'skipped', agentKind: 'dsh' })
  })

  it('writes a dsh headless patch with a managed she-proxy provider and default model', async () => {
    const root = await home()
    const result = await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'dsh', endpoint: 'http://she-sbx-model-proxy:8080/v1', allowedModels: ['deepseek-test', 'deepseek-mini'],
    })
    expect(result).toMatchObject({ status: 'configured', agentKind: 'dsh' })
    const path = join(root, '.dsh', 'profiles', 'headless', 'cordis.patch.yml')
    const text = await readFile(path, 'utf8')
    expect(text).toContain('Managed by SHE')
    const parsed = parseYaml(text) as any[]
    expect(parsed.find(entry => entry.id === 'llm-pi-ai').config.providers['she-proxy']).toEqual({
      displayName: 'SHE model proxy',
      apiKeyEnv: 'SHE_MODEL_PROXY_API_KEY',
      api: 'openai-completions',
      baseURL: 'http://she-sbx-model-proxy:8080/v1',
      compat: { supportsDeveloperRole: false, maxTokensField: 'max_tokens' },
      models: [
        { id: 'deepseek-test', name: 'deepseek-test' },
        { id: 'deepseek-mini', name: 'deepseek-mini' },
      ],
    })
    expect(parsed.find(entry => entry.id === 'agent-default-model').config).toEqual({
      provider: 'she-proxy', model: 'deepseek-test',
    })
    expect(text).not.toContain('sk-')
    expect(text).not.toContain('she-cap-')
    const webPath = join(root, '.dsh', 'profiles', 'web', 'cordis.patch.yml')
    await expect(readFile(webPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    const acpPath = join(root, '.dsh', 'profiles', 'acp', 'cordis.patch.yml')
    const acpText = await readFile(acpPath, 'utf8')
    expect(acpText).toContain('provider: she-proxy')
    expect(acpText).toContain('http://she-sbx-model-proxy:8080/v1')
  })

  it('merges dsh providers without replacing user providers, comments or an existing default model', async () => {
    const root = await home()
    const path = join(root, '.dsh', 'profiles', 'headless', 'cordis.patch.yml')
    await mkdir(dirname(path), { recursive: true })
    const original = `# user-managed dsh patch
- id: llm-pi-ai
  config:
    providers:
      # keep my provider
      my-gateway:
        apiKeyEnv: MY_GATEWAY_KEY
        api: openai-completions
        baseURL: https://my.example/v1
        models:
          - id: my-model
- id: agent-default-model
  config:
    provider: my-gateway
    model: my-model
- id: other-plugin
  config:
    keep: true
`
    await writeFile(path, original, { mode: 0o600 })
    const result = await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'dsh', endpoint: 'http://proxy/v2', allowedModels: ['deepseek-test'],
    })
    expect(result).toMatchObject({
      status: 'merged', agentKind: 'dsh',
      detail: expect.stringContaining('existing default model my-gateway/my-model preserved'),
    })
    const text = await readFile(path, 'utf8')
    expect(text).toContain('# user-managed dsh patch')
    expect(text).toContain('# keep my provider')
    expect(text).toContain('other-plugin')
    expect(text).not.toContain('Managed by SHE')
    const parsed = parseYaml(text) as any[]
    const llm = parsed.find(entry => entry.id === 'llm-pi-ai')
    expect(llm.config.providers['my-gateway']).toEqual({
      apiKeyEnv: 'MY_GATEWAY_KEY',
      api: 'openai-completions',
      baseURL: 'https://my.example/v1',
      models: [{ id: 'my-model' }],
    })
    expect(llm.config.providers['she-proxy'].baseURL).toBe('http://proxy/v2')
    expect(parsed.find(entry => entry.id === 'agent-default-model').config).toEqual({
      provider: 'my-gateway', model: 'my-model',
    })
    const second = await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'dsh', endpoint: 'http://proxy/v3', allowedModels: ['deepseek-test', 'deepseek-mini'],
    })
    expect(second.status).toBe('merged')
    const secondText = await readFile(path, 'utf8')
    expect(secondText.match(/id: llm-pi-ai/g)).toHaveLength(1)
    expect(secondText.match(/id: agent-default-model/g)).toHaveLength(1)
    expect(secondText).toContain('http://proxy/v3')
    const acpPath = join(root, '.dsh', 'profiles', 'acp', 'cordis.patch.yml')
    const acpText = await readFile(acpPath, 'utf8')
    expect(acpText).toContain('http://proxy/v3')
    expect(acpText.match(/id: llm-pi-ai/g)).toHaveLength(1)
    await expect(readFile(join(root, '.dsh', 'profiles', 'web', 'cordis.patch.yml'), 'utf8'))
      .rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('updates an existing she-proxy dsh default model and preserves malformed YAML', async () => {
    const root = await home()
    const path = join(root, '.dsh', 'profiles', 'headless', 'cordis.patch.yml')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `- id: agent-default-model
  config:
    provider: she-proxy
    model: old-model
`, { mode: 0o600 })
    await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'dsh', endpoint: 'http://proxy/v1', allowedModels: ['new-model'],
    })
    const parsed = parseYaml(await readFile(path, 'utf8')) as any[]
    expect(parsed.find(entry => entry.id === 'agent-default-model').config).toEqual({
      provider: 'she-proxy', model: 'new-model',
    })

    const malformed = '- id: llm-pi-ai\n  config: [\n'
    await writeFile(path, malformed, { mode: 0o600 })
    const result = await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'dsh', endpoint: 'http://proxy/v2', allowedModels: ['new-model'],
    })
    expect(result.status).toBe('preserved')
    expect(await readFile(path, 'utf8')).toBe(malformed)
  })

  it('writes a Kimi config.toml with an env-key provider and preserves an existing config', async () => {
    const root = await home()
    const first = await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'kimi', endpoint: 'http://proxy/v1', allowedModels: ['kimi-test'],
    })
    expect(first).toMatchObject({ status: 'configured', agentKind: 'kimi' })
    const path = join(root, '.kimi-code', 'config.toml')
    const text = await readFile(path, 'utf8')
    expect(text).toContain('default_model = "she-proxy/kimi-test"')
    expect(text).toContain('[providers.she-proxy]')
    expect(text).toContain('api_key_env = "SHE_MODEL_PROXY_API_KEY"')
    expect(text).toContain('base_url = "http://proxy/v1"')
    expect(text).not.toContain('sk-')
    await writeFile(path, 'custom = true\n', { mode: 0o600 })
    const second = await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'kimi-code', endpoint: 'http://proxy/v2', allowedModels: ['kimi-test'],
    })
    expect(second.status).toBe('preserved')
    expect(await readFile(path, 'utf8')).toBe('custom = true\n')
  })

  it('merges a Pi models.json provider without touching other providers', async () => {
    const root = await home()
    const path = join(root, '.pi', 'agent', 'models.json')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify({ providers: { custom: { baseUrl: 'https://custom/v1', api: 'openai-completions', apiKey: 'CUSTOM_KEY', models: [{ id: 'custom-model' }] } } }), { mode: 0o600 })
    const result = await configureAgentForModelProxy({
      homeRoot: root, agentKind: 'pi', endpoint: 'http://proxy/v1', allowedModels: ['gpt-test', 'gpt-mini'],
    })
    expect(result).toMatchObject({ status: 'merged', agentKind: 'pi' })
    const parsed = JSON.parse(await readFile(path, 'utf8')) as Record<string, any>
    expect(parsed.providers.custom.models).toEqual([{ id: 'custom-model' }])
    expect(parsed.providers['she-proxy']).toEqual({
      baseUrl: 'http://proxy/v1',
      api: 'openai-completions',
      apiKey: 'SHE_MODEL_PROXY_API_KEY',
      models: [{ id: 'gpt-test', name: 'gpt-test' }, { id: 'gpt-mini', name: 'gpt-mini' }],
    })
    expect(JSON.stringify(parsed)).not.toContain('sk-')
  })

  it('writes multiple dsh providers and a provider-specific default for multi-route sandboxes', async () => {
    const root = await home()
    const result = await configureAgentForModelProxy({
      homeRoot: root,
      agentKind: 'dsh',
      endpoint: 'http://unused/v1',
      routes: [
        {
          id: 'openai-main',
          provider: 'openai',
          endpoint: 'http://she-proxy:8080/__she/routes/openai-main/v1',
          allowedModels: ['gpt-5.1', 'gpt-5.1-mini'],
          models: [{ id: 'gpt-5.1', name: 'GPT 5.1', efforts: ['low', 'high'] }, { id: 'gpt-5.1-mini' }],
        },
        { id: 'deepseek-main', provider: 'deepseek', endpoint: 'http://she-proxy:8080/__she/routes/deepseek-main/v1', allowedModels: ['deepseek-chat'] },
      ],
    })
    expect(result).toMatchObject({ status: 'configured', agentKind: 'dsh' })
    const parsed = parseYaml(await readFile(join(root, '.dsh', 'profiles', 'acp', 'cordis.patch.yml'), 'utf8')) as any[]
    const llm = parsed.find(entry => entry.id === 'llm-pi-ai')
    expect(Object.keys(llm.config.providers)).toEqual(expect.arrayContaining(['she-proxy-openai-main', 'she-proxy-deepseek-main']))
    expect(llm.config.providers['she-proxy-openai-main'].models).toEqual([
      { id: 'gpt-5.1', name: 'GPT 5.1', reasoningEfforts: { low: 'low', high: 'high' } },
      { id: 'gpt-5.1-mini', name: 'gpt-5.1-mini' },
    ])
    expect(parsed.find(entry => entry.id === 'agent-default-model')).toMatchObject({
      config: { provider: 'she-proxy-openai-main', model: 'gpt-5.1' },
    })
  })

  it('writes multiple OpenCode providers for multi-route sandboxes', async () => {
    const root = await home()
    const result = await configureAgentForModelProxy({
      homeRoot: root,
      agentKind: 'opencode',
      endpoint: 'http://unused/v1',
      routes: [
        { id: 'openai-main', provider: 'openai', endpoint: 'http://she-proxy:8080/__she/routes/openai-main/v1', allowedModels: ['gpt-5.1'] },
        { id: 'deepseek-main', provider: 'deepseek', endpoint: 'http://she-proxy:8080/__she/routes/deepseek-main/v1', allowedModels: ['deepseek-chat'] },
      ],
    })
    expect(result).toMatchObject({ status: 'configured', agentKind: 'opencode' })
    const parsed = JSON.parse(stripJsoncForTest(await readFile(join(root, '.config', 'opencode', 'opencode.jsonc'), 'utf8'))) as any
    expect(parsed.model).toBe('she-proxy-openai-main/gpt-5.1')
    expect(parsed.providers['she-proxy-openai-main'].settings.baseURL).toBe('http://she-proxy:8080/__she/routes/openai-main/v1')
    expect(parsed.providers['she-proxy-deepseek-main'].models).toHaveProperty('deepseek-chat')
  })

})
