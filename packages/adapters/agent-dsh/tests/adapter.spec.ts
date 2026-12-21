import { describe, expect, it } from 'vitest'
import type { SandboxExecResult } from '@she/protocol'
import { DshAgentAdapter } from '../src/index.js'

function result(overrides: Partial<SandboxExecResult> = {}): SandboxExecResult {
  return {
    exitCode: 0,
    stdout: '',
    stderr: '',
    truncated: false,
    timedOut: false,
    startedAt: 1,
    finishedAt: 2,
    ...overrides,
  }
}

describe('dsh adapter', () => {
  it('runs a headless prompt with stdin staging and emits final text', async () => {
    const requests: Parameters<ConstructorParameters<typeof DshAgentAdapter>[0]['exec']>[0][] = []
    const adapter = new DshAgentAdapter({
      exec: async request => {
        requests.push(request)
        if (request.command.some(value => value.includes('cat >'))) return result()
        if (request.command[2] === 'rm -f "$1"') return result()
        if (request.command.some(value => value.includes('--version'))) return result({ stdout: '0.3.0-rc.2\n' })
        return result({ stdout: '\u001b[32mfinal answer\u001b[0m\n' })
      },
    })
    expect(await adapter.health()).toMatchObject({ ok: true, version: '0.3.0-rc.2' })
    const session = await adapter.createSession({ adapterId: 'dsh', sessionKey: 'topic-1', workspace: { key: 'workspace', path: '/workspace' } })
    const events = []
    for await (const event of adapter.prompt({ promptId: 'p1', sessionId: session.sessionId, text: 'run tests' })) events.push(event.event)
    expect(events).toEqual([
      { kind: 'text-delta', text: 'final answer' },
      { kind: 'turn-end', reason: 'completed' },
    ])
    expect(requests.some(request => request.stdin === 'run tests')).toBe(true)
    const headless = requests.find(request => request.command.some(value => value.includes('--profile headless')))
    expect(headless?.command.join(' ')).toContain('--profile headless')
    expect(headless?.command).toEqual(expect.arrayContaining(['--add-dir', '/outbox']))
  })

  it('forwards explicit additional writable roots to dsh headless --add-dir', async () => {
    const requests: Parameters<ConstructorParameters<typeof DshAgentAdapter>[0]['exec']>[0][] = []
    const adapter = new DshAgentAdapter({
      additionalWritableRoots: ['/outbox', '/shared', '/outbox'],
      exec: async request => {
        requests.push(request)
        if (request.command.some(value => value.includes('cat >'))) return result()
        if (request.command[2] === 'rm -f "$1"') return result()
        return result({ stdout: 'ok' })
      },
    })
    const session = await adapter.createSession({ adapterId: 'dsh', sessionKey: 'topic-2', workspace: { key: 'workspace', path: '/workspace' } })
    for await (const _event of adapter.prompt({ promptId: 'p2', sessionId: session.sessionId, text: 'run' })) { /* drain */ }
    const headless = requests.find(request => request.command.some(value => value.includes('--profile headless')))
    expect(headless?.command).toEqual(expect.arrayContaining(['--add-dir', '/outbox', '--add-dir', '/shared']))
    expect(headless?.command.filter(value => value === '--add-dir')).toHaveLength(2)
  })
})
