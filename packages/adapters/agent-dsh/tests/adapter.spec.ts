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
        if (request.command.some(value => value.includes('--version'))) return result({ stdout: '0.2.2-rc.5\n' })
        return result({ stdout: '\u001b[32mfinal answer\u001b[0m\n' })
      },
    })
    expect(await adapter.health()).toMatchObject({ ok: true, version: '0.2.2-rc.5' })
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
  })
})
