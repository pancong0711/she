import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SandboxExecRequest, SandboxSpec } from '../src/api/broker'
import { createSandbox, execSandbox, pullSandboxImage } from '../src/api/broker'
import { startJob } from '../src/api/jobs'

const storage = new Map<string, string>()

function installBrowserGlobals(pairingToken = 'pairing-token-test'): void {
  storage.clear()
  if (pairingToken !== '') storage.set('she.pairingToken', pairingToken)
  vi.stubGlobal('window', {
    location: { hostname: '127.0.0.1', origin: 'http://127.0.0.1:8787' },
  })
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) },
  })
}

function jsonResponse(value: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({ ok: true, value }),
  } as unknown as Response
}

function headersOf(callIndex = 0): Record<string, string> {
  const call = vi.mocked(fetch).mock.calls[callIndex]
  expect(call).toBeDefined()
  return (call?.[1]?.headers ?? {}) as Record<string, string>
}

describe('PWA local action headers', () => {
  beforeEach(() => {
    installBrowserGlobals()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('sends local action and pairing headers on sandbox create, exec and image pull', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ name: 'sbx-test' }))
      .mockResolvedValueOnce(jsonResponse({ exitCode: 0, stdout: '', stderr: '', truncated: false, timedOut: false, startedAt: 1, finishedAt: 2 }))
      .mockResolvedValueOnce(new Response('{"type":"done","cached":true}\n', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const spec = {
      name: 'sbx-test',
      role: 'utility',
      agentId: 'claude-code-acp',
      image: 'she-claude-code-acp-worker:0.1.0',
      networkMode: 'egress',
    } as SandboxSpec
    const exec: SandboxExecRequest = { command: ['true'], cwd: '/workspace', timeoutMs: 1_000 }

    await createSandbox(spec)
    await execSandbox('sbx-test', exec)
    await pullSandboxImage('she-claude-code-acp-worker:0.1.0')

    expect(fetchMock).toHaveBeenCalledTimes(3)
    for (const index of [0, 1, 2]) {
      expect(headersOf(index)).toMatchObject({
        'x-she-local-action': '1',
        'x-she-pairing-token': 'pairing-token-test',
        'content-type': 'application/json',
      })
    }
    expect(headersOf(2).accept).toBe('application/x-ndjson')
  })

  it('sends local action and pairing headers when starting an agent image build job', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({
      id: 'job-1',
      kind: 'agent-image-build',
      status: 'queued',
      createdAt: 1,
      startedAt: null,
      finishedAt: null,
      exitCode: null,
    }))
    vi.stubGlobal('fetch', fetchMock)

    await startJob('agent-image-build', { agentId: 'claude-code-acp', version: '0.118.1' })

    expect(headersOf()).toMatchObject({
      accept: 'application/json',
      'content-type': 'application/json',
      'x-she-local-action': '1',
      'x-she-pairing-token': 'pairing-token-test',
    })
  })
})
