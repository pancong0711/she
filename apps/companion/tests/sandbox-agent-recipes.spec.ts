import { describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free companion ESM helper
import { SANDBOX_AGENT_RECIPES, sandboxAgentRecipeCatalog } from '../sandbox-agent-recipes.mjs'

describe('sandbox agent recipes', () => {
  it('provides pinned recipes for the supported agents', () => {
    expect(SANDBOX_AGENT_RECIPES.map(item => item.id).sort()).toEqual(['dsh', 'dsh-acp', 'dsh-web', 'hermes', 'kimi', 'opencode', 'pi', 'qwen', 'qwen-code-0', 'zcode'])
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
        expect(item.bootstrap.command[2]).toContain('exec ')
        expect(item.bootstrap.command[2]).toContain(item.runtime.command[0])
      }
    }
    const opencode = SANDBOX_AGENT_RECIPES.find(item => item.id === 'opencode')
    expect(opencode?.runtime).toMatchObject({ kind: 'opencode', containerPort: 4096, healthPath: '/api/info' })
    expect(opencode?.runtime?.command).toContain('serve')
    expect(opencode?.capabilities.chatRoutable).toBe(true)
    expect(opencode?.capabilities.modelDiscovery).toBe(true)
    for (const id of ['hermes', 'pi', 'kimi']) {
      expect(SANDBOX_AGENT_RECIPES.find(item => item.id === id)?.capabilities.chatRoutable).toBe(false)
    }
    expect(SANDBOX_AGENT_RECIPES.find(item => item.id === 'dsh')).toMatchObject({
      capabilities: { chatRoutable: true, modelDiscovery: false, sessionResume: false },
      runtime: { kind: 'dsh', mode: 'command' },
      modelProxySupport: { mode: 'managed-config' },
    })
    expect(SANDBOX_AGENT_RECIPES.find(item => item.id === 'dsh-acp')).toMatchObject({
      capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
      runtime: { kind: 'dsh', mode: 'http', containerPort: 4103, healthPath: '/v1/health', command: ['she-dsh-acp-start'] },
      imageBuildMode: 'runtime-worker',
      imageBuildBaseImage: 'node:24-bookworm',
      modelProxySupport: { mode: 'managed-config' },
    })
    expect(SANDBOX_AGENT_RECIPES.find(item => item.id === 'dsh-web')).toMatchObject({
      capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
      runtime: { kind: 'dsh', mode: 'http', containerPort: 4096, healthPath: '/api/v1/system/status' },
      modelProxySupport: { mode: 'managed-config' },
      auxiliaryPackages: [{ packageName: 'pnpm', version: '11.22.0' }],
      dshPlugins: [{ packageName: 'dsh-web-service', version: '0.8.1', profile: 'web' }],
    })
    const dshWeb = SANDBOX_AGENT_RECIPES.find(item => item.id === 'dsh-web')
    expect(dshWeb?.recommendedResources).toEqual({ cpus: 2, memoryMb: 4096, pids: 1024 })
    expect(dshWeb?.install.command[2]).toContain('--allow-scripts=@deepseek-ai/dsh,@deepseek-ai/dsh-subprocess-local,koffi,node-pty,protobufjs')
    expect(dshWeb?.install.command[2]).toContain('dsh plugin --profile web add dsh-web-service@0.8.1')
    expect(dshWeb?.bootstrap.command[2]).toContain('exec \'sh\' \'-lc\'')
    expect(dshWeb?.bootstrap.command[2]).toContain('exec dsh web --host \"$HOST_IP\" --port 4096 --no-open')
    expect(dshWeb?.bootstrap.command[2]).toContain('cd /workspace;')
    expect(SANDBOX_AGENT_RECIPES.find(item => item.id === 'qwen')).toMatchObject({
      capabilities: { chatRoutable: true, modelDiscovery: false, sessionResume: true },
      runtime: { kind: 'qwen-code', mode: 'command' },
    })
    expect(SANDBOX_AGENT_RECIPES.find(item => item.id === 'qwen-code-0')).toMatchObject({
      capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
      runtime: { kind: 'qwen-code-0', mode: 'http', containerPort: 4102, healthPath: '/v1/health', command: ['she-qwen-code0-start'] },
      imageBuildMode: 'runtime-worker',
      imageBuildBaseImage: 'node:24-bookworm',
      modelProxySupport: { mode: 'managed-config' },
    })
    expect(SANDBOX_AGENT_RECIPES.find(item => item.id === 'zcode')?.runtimeStatus).toBe('bridge-only')
    expect(sandboxAgentRecipeCatalog().slice(0, 3).map(item => item.id)).toEqual(['opencode', 'dsh-acp', 'qwen-code-0'])
  })

  it('only exposes immutable catalog data', () => {
    const catalog = sandboxAgentRecipeCatalog()
    expect(catalog).toHaveLength(10)
    expect(catalog.find(item => item.id === 'opencode')?.knownVersions).toContain('2.4.2')
    expect(JSON.stringify(catalog)).not.toContain('password')
  })
})
