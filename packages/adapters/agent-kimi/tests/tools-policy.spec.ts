import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  KIMI_NO_SUBAGENT_TOOLS,
  applyKimiWorkerPolicy,
  ensureKimiNoSubagentConfig,
  mergeKimiToolsDisabledText,
} from '../src/index.js'

describe('Kimi official [tools] worker policy', () => {
  it('appends an official tools table when config.toml does not exist', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-kimi-tools-'))
    try {
      const result = await ensureKimiNoSubagentConfig({ kimiHome: dir })
      expect(result).toMatchObject({ path: join(dir, 'config.toml'), status: 'applied' })
      const text = await readFile(result.path, 'utf8')
      expect(text).toContain('[tools]')
      expect(text).toContain(`disabled = ${JSON.stringify(KIMI_NO_SUBAGENT_TOOLS)}`)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('preserves user enabled/disabled arrays and other tables idempotently', () => {
    const source = [
      'default_model = "kimi-k2"',
      '',
      '[tools]',
      'enabled = ["Read"]',
      'disabled = ["Bash", "Agent"]',
      '',
      '[providers.she-proxy]',
      'type = "openai"',
      '',
    ].join('\n')
    const once = mergeKimiToolsDisabledText(source)
    expect(once).toContain('enabled = ["Read"]')
    expect(once).toContain('disabled = ["Bash","Agent","AgentSwarm"]')
    expect(once).toContain('[providers.she-proxy]')
    expect(once.match(/\[tools\]/g)).toHaveLength(1)
    expect(mergeKimiToolsDisabledText(once)).toBe(once)
  })

  it('applies only when SHE_KIMI_WORKER_POLICY=no-subagent', async () => {
    const env = { HOME: '/home/agent', SHE_KIMI_WORKER_POLICY: 'standard' }
    await expect(applyKimiWorkerPolicy(env)).resolves.toBeUndefined()
    const dir = await mkdtemp(join(tmpdir(), 'she-kimi-tools-'))
    try {
      const applied = await applyKimiWorkerPolicy({ HOME: dir, SHE_KIMI_WORKER_POLICY: 'no-subagent' })
      expect(applied).toMatchObject({ status: 'applied' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
