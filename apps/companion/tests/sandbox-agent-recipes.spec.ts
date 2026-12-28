import { describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free companion ESM helper
import { SANDBOX_AGENT_RECIPES, sandboxAgentRecipeCatalog, sandboxAgentRecipeWithVersion } from '../sandbox-agent-recipes.mjs'

describe('sandbox agent recipes', () => {
  it('provides pinned recipes for the supported agents', () => {
    expect(SANDBOX_AGENT_RECIPES.map(item => item.id).sort()).toEqual(['claude-code-acp', 'codex-acp', 'dsh', 'dsh-acp', 'dsh-acp-minimal', 'hermes', 'kimi-acp-no-subagent', 'mcode-acp', 'mcode-acp-no-subagent', 'opencode', 'pi', 'qwen', 'qwen-code-0', 'zcode'])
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
    for (const id of ['hermes', 'pi']) {
      expect(SANDBOX_AGENT_RECIPES.find(item => item.id === id)?.capabilities.chatRoutable).toBe(false)
    }
    expect(SANDBOX_AGENT_RECIPES.find(item => item.id === 'dsh')).toMatchObject({
      version: '0.3.0-rc.2',
      knownVersions: ['0.3.0-rc.2', '0.2.2-rc.5'],
      capabilities: { chatRoutable: true, modelDiscovery: false, sessionResume: false },
      runtime: { kind: 'dsh', mode: 'command' },
      modelProxySupport: { mode: 'managed-config' },
    })
    const dshAcp = SANDBOX_AGENT_RECIPES.find(item => item.id === 'dsh-acp')
    expect(dshAcp).toMatchObject({
      version: '0.3.0-rc.2',
      knownVersions: ['0.3.0-rc.2', '0.2.2-rc.5'],
      capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
      runtime: { kind: 'dsh', mode: 'http', containerPort: 4103, healthPath: '/v1/health', command: ['she-dsh-acp-start'] },
      imageBuildMode: 'runtime-worker',
      imageBuildBaseImage: 'node:24-bookworm',
      modelProxySupport: { mode: 'managed-config' },
    })
    expect(dshAcp?.install.command[2]).toContain('--allow-scripts=@deepseek-ai/dsh,@deepseek-ai/dsh-subprocess-local,koffi,node-pty,protobufjs')
    expect(dshAcp?.install.command[2]).toContain('NPM_CONFIG_ENGINE_STRICT=true npm install')
    expect(dshAcp?.install.command[2]).toContain('@deepseek-ai/dsh@0.3.0-rc.2')
    const dshAcpRollback = sandboxAgentRecipeWithVersion('dsh-acp', '0.2.2-rc.5')
    expect(dshAcpRollback.install.command[2]).toContain('@deepseek-ai/dsh@0.2.2-rc.5')
    expect(dshAcpRollback.install.command[2]).toContain('NPM_CONFIG_ENGINE_STRICT=true npm install')
    const dshAcpMinimal = SANDBOX_AGENT_RECIPES.find(item => item.id === 'dsh-acp-minimal')
    expect(dshAcpMinimal).toMatchObject({
      version: '0.3.0-rc.2',
      knownVersions: ['0.3.0-rc.2', '0.2.2-rc.5'],
      capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
      runtime: { kind: 'dsh', mode: 'http', containerPort: 4103, healthPath: '/v1/health', command: ['she-dsh-acp-minimal-start'] },
      image: 'she-dsh-acp-minimal-worker:0.1.0',
      imageBuildMode: 'runtime-worker',
      imageBuildBaseImage: 'node:24-bookworm',
      modelProxySupport: { mode: 'managed-config' },
    })
    expect(dshAcpMinimal?.notes.join(' ')).toContain('acp-minimal.cordis.patch.yml')
    expect(dshAcpMinimal?.notes.join(' ')).toContain('持久 bash')
    expect(SANDBOX_AGENT_RECIPES.some(item => item.id === 'dsh-web')).toBe(false)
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
    const kimi = SANDBOX_AGENT_RECIPES.find(item => item.id === 'kimi-acp-no-subagent')
    expect(kimi).toMatchObject({
      version: '2.10.1',
      knownVersions: ['2.10.1'],
      capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
      runtime: { kind: 'kimi', mode: 'http', containerPort: 4104, healthPath: '/v1/health', command: ['she-kimi-sidecar-start'] },
      image: 'she-kimi-acp-worker:0.1.0',
      imageBuildMode: 'runtime-worker',
      modelProxySupport: { mode: 'managed-config' },
    })
    expect(kimi?.notes.join(' ')).toContain('[tools] disabled')
    expect(kimi?.notes.join(' ')).toContain('AgentSwarm')
    expect(SANDBOX_AGENT_RECIPES.some(item => item.id === 'kimi-acp-minimal')).toBe(false)
    expect(SANDBOX_AGENT_RECIPES.find(item => item.id === 'mcode-acp')).toMatchObject({
      version: '0.8.8',
      knownVersions: ['0.8.8'],
      capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
      runtime: { kind: 'mcode', mode: 'http', containerPort: 4105, healthPath: '/v1/health', command: ['she-mcode-sidecar-start'] },
      image: 'she-mcode-acp-worker:0.1.0',
      imageBuildMode: 'runtime-worker',
      modelProxySupport: { mode: 'managed-config' },
    })
    expect(SANDBOX_AGENT_RECIPES.find(item => item.id === 'mcode-acp')?.install.command[2]).toContain('--allow-scripts=@minimax-ai/code,better-sqlite3')
    const mcodeNoSubagent = SANDBOX_AGENT_RECIPES.find(item => item.id === 'mcode-acp-no-subagent')
    expect(mcodeNoSubagent).toMatchObject({
      version: '0.8.8',
      knownVersions: ['0.8.8'],
      image: 'she-mcode-acp-no-subagent-worker:0.1.0',
      capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
      runtime: { kind: 'mcode', mode: 'http', containerPort: 4105, healthPath: '/v1/health', command: ['she-mcode-no-subagent-sidecar-start'] },
      imageBuildMode: 'runtime-worker',
      imageBuildBaseImage: 'node:24-bookworm',
      modelProxySupport: { mode: 'managed-config' },
    })
    expect(mcodeNoSubagent?.install.command[2]).toContain('--allow-scripts=@minimax-ai/code,better-sqlite3')
    expect(mcodeNoSubagent?.notes.join(' ')).toContain('agents.default.features.delegation:false')
    expect(mcodeNoSubagent?.notes.join(' ')).toContain('task_append')
    expect(mcodeNoSubagent?.notes.join(' ')).toContain('run_code')
    const claudeCode = SANDBOX_AGENT_RECIPES.find(item => item.id === 'claude-code-acp')
    expect(claudeCode).toMatchObject({
      version: '0.118.1',
      knownVersions: ['0.118.1'],
      capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
      runtime: { kind: 'claude-code', mode: 'http', containerPort: 4106, healthPath: '/v1/health', command: ['she-claude-code-sidecar-start'] },
      image: 'she-claude-code-acp-worker:0.1.0',
      imageBuildMode: 'runtime-worker',
      imageBuildBaseImage: 'node:24-bookworm',
      modelProxySupport: { mode: 'managed-config' },
    })
    expect(claudeCode?.install.command[2]).toContain('@agentclientprotocol/claude-agent-acp@0.118.1')
    const codex = SANDBOX_AGENT_RECIPES.find(item => item.id === 'codex-acp')
    expect(codex).toMatchObject({
      version: '2.16.1',
      knownVersions: ['2.16.1'],
      capabilities: { chatRoutable: true, modelDiscovery: true, sessionResume: true },
      runtime: { kind: 'codex', mode: 'http', containerPort: 4107, healthPath: '/v1/health', command: ['she-codex-sidecar-start'] },
      image: 'she-codex-acp-worker:0.1.0',
      imageBuildMode: 'runtime-worker',
      imageBuildBaseImage: 'node:24-bookworm',
      modelProxySupport: { mode: 'managed-config' },
    })
    expect(codex?.install.command[2]).toContain('@agentclientprotocol/codex-acp@2.16.1')
    expect(codex?.notes.join(' ')).toContain('SHE_CODEX_MAX_CONCURRENT_PROMPTS')
    expect(codex?.notes.join(' ')).toContain('wire_api="responses"')
    expect(codex?.notes.join(' ')).toContain('INITIAL_AGENT_MODE=agent-full-access')
    expect(codex?.notes.join(' ')).toContain('bundled bwrap')
    expect(SANDBOX_AGENT_RECIPES.find(item => item.id === 'zcode')?.runtimeStatus).toBe('bridge-only')
    expect(sandboxAgentRecipeCatalog().slice(0, 4).map(item => item.id)).toEqual(['opencode', 'dsh-acp', 'dsh-acp-minimal', 'qwen-code-0'])
  })

  it('declares upstream protocol and route-count constraints for model-proxy recipes', () => {
    const byId = new Map(SANDBOX_AGENT_RECIPES.map(item => [item.id, item]))
    expect(byId.get('claude-code-acp')?.modelProxySupport).toMatchObject({
      mode: 'managed-config',
      protocols: ['anthropic-messages'],
      maxRoutes: 1,
    })
    expect(byId.get('codex-acp')?.modelProxySupport).toMatchObject({
      mode: 'managed-config',
      protocols: ['openai-responses'],
      maxRoutes: 1,
    })
    for (const id of ['opencode', 'dsh-acp', 'dsh-acp-minimal', 'qwen-code-0', 'kimi-acp-no-subagent', 'mcode-acp', 'mcode-acp-no-subagent', 'pi']) {
      expect(byId.get(id)?.modelProxySupport).toMatchObject({ protocols: ['openai-chat'] })
    }
  })

  it('only exposes immutable catalog data', () => {
    const catalog = sandboxAgentRecipeCatalog()
    expect(catalog).toHaveLength(14)
    expect(catalog.find(item => item.id === 'opencode')?.knownVersions).toContain('2.4.2')
    expect(JSON.stringify(catalog)).not.toContain('password')
  })
})
