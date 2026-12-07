import { describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free companion ESM helper
import { SANDBOX_AGENT_RECIPES, sandboxAgentRecipeCatalog } from '../sandbox-agent-recipes.mjs'

describe('sandbox agent recipes', () => {
  it('provides pinned recipes for the supported agents', () => {
    expect(SANDBOX_AGENT_RECIPES.map(item => item.id).sort()).toEqual(['dsh', 'hermes', 'kimi', 'opencode', 'pi', 'qwen', 'qwen0', 'zcode'])
    for (const item of SANDBOX_AGENT_RECIPES) {
      expect(item.packageName).not.toContain('latest')
      expect(item.version).toMatch(/^\d+\.\d+\.\d+/)
      expect(item.install.command[0]).toBe('sh')
      expect(item.install.command[1]).toBe('-lc')
      expect(item.install.command[2]).toContain('/home/agent/.local')
      expect(item.install.command[2]).toContain('npm install --help')
      expect(item.install.command[2]).toContain(`--allow-scripts=${item.packageName}`)
      expect(item.smoke.command[0]).toBe(item.binary)
      expect(item.smoke.command).toContain('--version')
      expect(item.modelProxySupport.mode).toMatch(/^(managed-config|environment|unsupported)$/)
      if (item.runtime === undefined) {
        expect(item.bootstrap.command[2]).toContain('exec sleep infinity')
      } else {
        expect(item.bootstrap.command[2]).toContain(`exec ${item.runtime.command.join(' ')}`)
      }
    }
    const opencode = SANDBOX_AGENT_RECIPES.find(item => item.id === 'opencode')
    expect(opencode?.runtime).toMatchObject({ kind: 'opencode', containerPort: 4101, healthPath: '/v1/health' })
    expect(opencode?.runtime?.command).toContain('she-opencode-start')
    expect(opencode?.capabilities.chatRoutable).toBe(true)
    expect(opencode?.capabilities.modelDiscovery).toBe(true)
    for (const id of ['hermes', 'pi', 'kimi']) {
      expect(SANDBOX_AGENT_RECIPES.find(item => item.id === id)?.capabilities.chatRoutable).toBe(false)
    }
    expect(SANDBOX_AGENT_RECIPES.find(item => item.id === 'dsh')).toMatchObject({
      capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
      runtime: { kind: 'dsh', mode: 'http', containerPort: 4103, healthPath: '/v1/health' },
      modelProxySupport: { mode: 'managed-config' },
    })
    expect(SANDBOX_AGENT_RECIPES.find(item => item.id === 'qwen')).toMatchObject({
      capabilities: { chatRoutable: true, modelDiscovery: false, sessionResume: true },
      runtime: { kind: 'qwen-code', mode: 'command' },
    })
    expect(SANDBOX_AGENT_RECIPES.find(item => item.id === 'qwen0')).toMatchObject({
      capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
      runtime: { kind: 'qwen-code-0', mode: 'http', containerPort: 4102, healthPath: '/v1/health' },
    })
    expect(SANDBOX_AGENT_RECIPES.find(item => item.id === 'zcode')?.runtimeStatus).toBe('bridge-only')
  })

  it('only exposes immutable catalog data', () => {
    const catalog = sandboxAgentRecipeCatalog()
    expect(catalog).toHaveLength(8)
    expect(catalog.find(item => item.id === 'opencode')?.knownVersions).toContain('2.4.2')
    expect(JSON.stringify(catalog)).not.toContain('password')
  })
})
