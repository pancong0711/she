import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assertModelProxySpec, modelProxyAgentSocketPath, modelProxyRoutesOf, removeModelProxyAgentSocket, UNIX_SOCKET_PATH_MAX_BYTES } from '@she/broker'

const cleanup: string[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(path => rm(path, { recursive: true, force: true }))) })

describe('Agent Unix socket path safety', () => {
  it('uses the sandbox-local path when it fits the platform limit', () => {
    const root = '/home/she/sandboxes/sbx-test'
    const path = modelProxyAgentSocketPath(root, '/run/user/1000/she/agent-sockets')
    expect(path).toBe('/home/she/sandboxes/sbx-test/agent-runtime/agent.sock')
  })

  it('falls back to a deterministic short path for a long dataRoot', async () => {
    const shortRoot = await mkdtemp(join(tmpdir(), 'she-agent-sock-'))
    cleanup.push(shortRoot)
    const root = join('/tmp', 'x'.repeat(180), 'sandboxes', 'sbx-test')
    const first = modelProxyAgentSocketPath(root, shortRoot)
    const second = modelProxyAgentSocketPath(root, shortRoot)
    expect(first).toBe(second)
    expect(first.startsWith(shortRoot)).toBe(true)
    expect(first.endsWith('/agent.sock')).toBe(true)
    expect(first).not.toContain('x'.repeat(20))
    expect(Buffer.byteLength(first, 'utf8')).toBeLessThanOrEqual(UNIX_SOCKET_PATH_MAX_BYTES)
    const unrelated = modelProxyAgentSocketPath(join('/tmp', 'y'.repeat(180), 'sandboxes', 'sbx-test'), shortRoot)
    expect(unrelated).not.toBe(first)
  })

  it('fails with an actionable error when even the configured fallback is too long', () => {
    const root = join('/tmp', 'x'.repeat(180), 'sandboxes', 'sbx-test')
    const tooLong = join('/tmp', 'y'.repeat(150))
    expect(() => modelProxyAgentSocketPath(root, tooLong)).toThrow('SHE_AGENT_SOCKET_DIR')
  })

  it('removes the external fallback socket on sandbox destroy', async () => {
    const shortRoot = await mkdtemp(join(tmpdir(), 'she-agent-sock-cleanup-'))
    cleanup.push(shortRoot)
    const root = join('/tmp', 'x'.repeat(180), 'sandboxes', 'sbx-test')
    const path = modelProxyAgentSocketPath(root, shortRoot)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, 'stale-socket-marker')
    await removeModelProxyAgentSocket(root, shortRoot)
    await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('model-proxy upstream header validation', () => {
  it('allows legacy OpenCode Go routes because the host proxy backfills x-opencode-session', () => {
    expect(() => assertModelProxySpec({
      name: 'sbx-test',
      role: 'worker',
      agentId: 'opencode',
      image: 'she-opencode:test',
      networkMode: 'model-proxy',
      allowedCallers: ['main'],
      modelProxy: {
        provider: 'opencode-go',
        credentialId: 'opencode-go-main',
        upstreamBaseUrl: 'https://opencode.ai/inference/go/openai/v1',
        allowedModels: ['gpt-5.1'],
      },
    })).not.toThrow()
  })

  it('rejects explicit incompatible Agent protocols but preserves legacy no-protocol routes', () => {
    const baseSpec = {
      name: 'sbx-claude',
      role: 'worker' as const,
      agentId: 'claude-code-acp',
      image: 'she-claude-code-acp-worker:test',
      networkMode: 'model-proxy' as const,
      allowedCallers: ['main'],
    }
    expect(() => assertModelProxySpec({
      ...baseSpec,
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        apiProtocols: ['openai-chat'],
        routes: [{
          id: 'openai-main',
          provider: 'openai',
          credentialId: 'openai-main',
          upstreamBaseUrl: 'https://api.openai.com/v1',
          apiProtocols: ['openai-chat'],
          allowedModels: ['gpt-a'],
        }],
      },
    })).toThrow(/requires upstream protocol anthropic-messages/)

    // Codex speaks Responses, but the host proxy adapts Chat-only routes to it.
    expect(() => assertModelProxySpec({
      ...baseSpec,
      agentId: 'codex-acp',
      modelProxy: {
        provider: 'aliyun',
        credentialId: 'aliyun-main',
        upstreamBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        routes: [{
          id: 'aliyun-main',
          provider: 'aliyun',
          credentialId: 'aliyun-main',
          upstreamBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          apiProtocols: ['openai-chat'],
          allowedModels: ['MiniMax/minimax-m4'],
        }],
      },
    })).not.toThrow()

    expect(() => assertModelProxySpec({
      ...baseSpec,
      agentId: 'codex-acp',
      modelProxy: {
        provider: 'anthropic',
        credentialId: 'anthropic-main',
        upstreamBaseUrl: 'https://api.anthropic.com',
        routes: [{
          id: 'anthropic-main',
          provider: 'anthropic',
          credentialId: 'anthropic-main',
          upstreamBaseUrl: 'https://api.anthropic.com',
          apiProtocols: ['anthropic-messages'],
          allowedModels: ['claude-sonnet'],
        }],
      },
    })).toThrow(/requires upstream protocol openai-responses/)

    expect(() => assertModelProxySpec({
      ...baseSpec,
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        routes: [{
          id: 'openai-main',
          provider: 'openai',
          credentialId: 'openai-main',
          upstreamBaseUrl: 'https://api.openai.com/v1',
          allowedModels: ['gpt-a'],
        }],
      },
    })).not.toThrow()
  })

  it('keeps other sandbox agents on their own required protocol without Codex adaptation leakage', () => {
    const baseSpec = {
      name: 'sbx-opencode',
      role: 'worker' as const,
      agentId: 'opencode',
      image: 'she-opencode:test',
      networkMode: 'model-proxy' as const,
      allowedCallers: ['main'],
    }
    expect(() => assertModelProxySpec({
      ...baseSpec,
      modelProxy: {
        provider: 'aliyun',
        credentialId: 'aliyun-main',
        upstreamBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        routes: [{
          id: 'aliyun-main',
          provider: 'aliyun',
          credentialId: 'aliyun-main',
          upstreamBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          apiProtocols: ['openai-chat'],
          allowedModels: ['qwen4-max'],
        }],
      },
    })).not.toThrow()

    expect(() => assertModelProxySpec({
      ...baseSpec,
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        routes: [{
          id: 'openai-main',
          provider: 'openai',
          credentialId: 'openai-main',
          upstreamBaseUrl: 'https://api.openai.com/v1',
          apiProtocols: ['openai-responses'],
          allowedModels: ['gpt-a'],
        }],
      },
    })).toThrow(/requires upstream protocol openai-chat/)
  })

  it('rejects duplicate protocols and preserves route protocol/auth metadata', () => {
    expect(() => assertModelProxySpec({
      name: 'sbx-invalid-protocol',
      role: 'worker',
      agentId: 'dsh-acp',
      image: 'she-dsh-acp-worker:test',
      networkMode: 'model-proxy',
      allowedCallers: ['main'],
      modelProxy: {
        provider: 'openai',
        credentialId: 'openai-main',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        routes: [{
          id: 'openai-main',
          provider: 'openai',
          credentialId: 'openai-main',
          upstreamBaseUrl: 'https://api.openai.com/v1',
          apiProtocols: ['openai-chat', 'openai-chat'],
          allowedModels: ['gpt-a'],
        }],
      },
    })).toThrow(/duplicate protocol/)

    const routes = modelProxyRoutesOf({
      provider: 'anthropic',
      credentialId: 'anthropic-main',
      upstreamBaseUrl: 'https://api.anthropic.com',
      apiProtocols: ['anthropic-messages'],
      authMode: 'x-api-key',
    })
    expect(routes[0]).toMatchObject({
      apiProtocols: ['anthropic-messages'],
      authMode: 'x-api-key',
    })
  })

  it('validates defaultRouteId/defaultModelId against the selected route allowlist', () => {
    const baseSpec = {
      name: 'sbx-defaults',
      role: 'worker' as const,
      agentId: 'dsh-acp',
      image: 'she-dsh-acp-worker:test',
      networkMode: 'model-proxy' as const,
      allowedCallers: ['main'],
    }
    const modelProxy = {
      provider: 'openai',
      credentialId: 'openai-main',
      upstreamBaseUrl: 'https://api.openai.com/v1',
      defaultRouteId: 'deepseek-main',
      defaultModelId: 'deepseek-chat',
      routes: [
        {
          id: 'openai-main',
          provider: 'openai',
          credentialId: 'openai-main',
          upstreamBaseUrl: 'https://api.openai.com/v1',
          allowedModels: ['gpt-a'],
        },
        {
          id: 'deepseek-main',
          provider: 'deepseek',
          credentialId: 'deepseek-main',
          upstreamBaseUrl: 'https://api.deepseek.com/v1',
          allowedModels: ['deepseek-chat'],
        },
      ],
    }
    expect(() => assertModelProxySpec({ ...baseSpec, modelProxy })).not.toThrow()
    expect(() => assertModelProxySpec({
      ...baseSpec,
      modelProxy: { ...modelProxy, defaultModelId: 'not-in-selected-route' },
    })).toThrow('defaultModelId is not allowed by the selected route')
  })

  it('accepts OpenCode Go routes with the session header', () => {
    expect(() => assertModelProxySpec({
      name: 'sbx-test',
      role: 'worker',
      agentId: 'opencode',
      image: 'she-opencode:test',
      networkMode: 'model-proxy',
      allowedCallers: ['main'],
      modelProxy: {
        provider: 'opencode-go',
        credentialId: 'opencode-go-main',
        upstreamBaseUrl: 'https://opencode.ai/inference/go/openai/v1',
        allowedModels: ['gpt-5.1'],
        upstreamHeaders: { 'x-opencode-session': 'session-1' },
      },
    })).not.toThrow()
  })
})
