import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import {
  applyMcodeWorkerPolicy,
  ensureMcodeNoSubagentConfig,
  mergeMcodeDelegationDisabledText,
  resolveMcodeDataDir,
} from '../src/index.js'

describe('MCode verified delegation-false worker policy', () => {
  it('creates config.yaml with agents.default.features.delegation=false when absent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-mcode-policy-'))
    try {
      const result = await ensureMcodeNoSubagentConfig({ dataDir: dir })
      expect(result).toMatchObject({ path: join(dir, 'config.yaml'), status: 'applied' })
      const parsed = parseYaml(await readFile(result.path, 'utf8')) as Record<string, any>
      expect(parsed.agents.default.features.delegation).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('preserves user providers, default model, comments and unrelated agent settings idempotently', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-mcode-policy-'))
    try {
      const file = join(dir, 'config.yaml')
      const source = [
        '# user-owned model proxy config',
        'defaultModel: custom_provider:she-model-proxy/mock-model',
        'custom_provider:',
        '  she-model-proxy:',
        '    name: SHE Model Proxy',
        '    options:',
        '      apiKey: "${SHE_MODEL_PROXY_API_KEY}"',
        '      baseURL: http://127.0.0.1:9999/v1',
        'agents:',
        '  custom:',
        '    model: keep-me',
        '',
      ].join('\n')
      await writeFile(file, source, 'utf8')
      const first = await ensureMcodeNoSubagentConfig({ dataDir: dir })
      expect(first.status).toBe('applied')
      const merged = await readFile(file, 'utf8')
      const parsed = parseYaml(merged) as Record<string, any>
      expect(parsed.defaultModel).toBe('custom_provider:she-model-proxy/mock-model')
      expect(parsed.custom_provider['she-model-proxy'].options.apiKey).toBe('${SHE_MODEL_PROXY_API_KEY}')
      expect(parsed.agents.custom.model).toBe('keep-me')
      expect(parsed.agents.default.features.delegation).toBe(false)
      expect(merged).toContain('# user-owned model proxy config')
      expect(mergeMcodeDelegationDisabledText(merged)).toBe(merged)
      const second = await ensureMcodeNoSubagentConfig({ dataDir: dir })
      expect(second.status).toBe('unchanged')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('fails closed on malformed or non-mapping config and does not rewrite it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-mcode-policy-'))
    try {
      const file = join(dir, 'config.yaml')
      await writeFile(file, 'agents: [not-a-map]\n', 'utf8')
      await expect(ensureMcodeNoSubagentConfig({ dataDir: dir })).rejects.toThrow('must be a YAML mapping')
      expect(await readFile(file, 'utf8')).toBe('agents: [not-a-map]\n')
      await writeFile(file, 'agents: [unclosed\n', 'utf8')
      await expect(ensureMcodeNoSubagentConfig({ dataDir: dir })).rejects.toThrow('not valid YAML')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('uses the official MINIMAX_DATA_DIR contract and gates on SHE_MCODE_WORKER_POLICY', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-mcode-policy-'))
    try {
      expect(resolveMcodeDataDir({ HOME: '/home/agent' })).toBe('/home/agent/.minimax')
      expect(resolveMcodeDataDir({ HOME: '/home/agent', MINIMAX_DATA_DIR: dir })).toBe(dir)
      await expect(applyMcodeWorkerPolicy({ HOME: dir, SHE_MCODE_WORKER_POLICY: 'standard' })).resolves.toBeUndefined()
      const applied = await applyMcodeWorkerPolicy({
        HOME: dir,
        MINIMAX_DATA_DIR: dir,
        SHE_MCODE_WORKER_POLICY: 'no-subagent',
      })
      expect(applied).toMatchObject({ status: 'applied' })
      await expect(applyMcodeWorkerPolicy({ HOME: dir, SHE_MCODE_WORKER_POLICY: 'minimal' }))
        .rejects.toThrow('SHE_MCODE_WORKER_POLICY must be "standard" or "no-subagent"')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
