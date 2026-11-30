import { describe, expect, it } from 'vitest'
import type { SandboxExecResult } from '@she/protocol'
import { QwenCodeAgentAdapter, parseQwenStreamJson } from '../src/index.js'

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

describe('Qwen Code adapter', () => {
  it('parses assistant text, thinking, tools and result events', () => {
    const parsed = parseQwenStreamJson([
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'qwen-session' }),
      JSON.stringify({
        type: 'assistant',
        session_id: 'qwen-session',
        message: {
          id: 'm1',
          content: [
            { type: 'thinking', thinking: 'checking' },
            { type: 'text', text: 'working' },
            { type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'pwd' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        session_id: 'qwen-session',
        message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success', session_id: 'qwen-session', result: 'done', usage: { input_tokens: 2, output_tokens: 3 } }),
    ].join('\n'))
    expect(parsed.sessionId).toBe('qwen-session')
    expect(parsed.sawResult).toBe(true)
    expect(parsed.events.map(item => item.event.kind)).toEqual([
      'reasoning-delta', 'text-delta', 'tool-call', 'tool-call', 'usage', 'turn-end',
    ])
  })

  it('runs headless prompts through stdin and resumes a session', async () => {
    const requests: Parameters<Parameters<typeof QwenCodeAgentAdapter>[0]['exec']>[0][] = []
    let promptRun = 0
    const adapter = new QwenCodeAgentAdapter({
      exec: async request => {
        requests.push(request)
        if (request.command.some(value => value.includes('cat >'))) return result()
        if (request.command[2] === 'rm -f "$1"') return result()
        if (request.command.some(value => value.includes('--version'))) return result({ stdout: '0.29.1\n' })
        if (!request.command.includes('--output-format')) return result()
        promptRun += 1
        return result({
          stdout: [
            JSON.stringify({ type: 'assistant', message: { id: `m${String(promptRun)}`, content: [{ type: 'text', text: promptRun === 1 ? 'first' : 'second' }] } }),
            JSON.stringify({ type: 'result', subtype: 'success', result: promptRun === 1 ? 'first' : 'second' }),
          ].join('\n'),
        })
      },
    })
    expect(await adapter.health()).toMatchObject({ ok: true, version: '0.29.1' })
    const created = await adapter.createSession({ adapterId: 'qwen-code', sessionKey: 'topic-1', workspace: { key: 'workspace', path: '/workspace' } })
    const first = []
    for await (const event of adapter.prompt({ promptId: 'p1', sessionId: created.sessionId, text: 'first prompt' })) first.push(event)
    expect(first.filter(item => item.event.kind === 'text-delta').map(item => item.event)).toEqual([{ kind: 'text-delta', text: 'first' }])
    const firstQwen = requests.find(request => request.command.includes('--output-format'))
    expect(firstQwen?.stdin).toBeUndefined()
    expect(firstQwen?.command).toContain('--session-id')
    expect(requests.some(request => request.stdin === 'first prompt')).toBe(true)

    await adapter.resumeSession(created.sessionId)
    const second = []
    for await (const event of adapter.prompt({ promptId: 'p2', sessionId: created.sessionId, text: 'second prompt' })) second.push(event)
    const secondQwen = requests.filter(request => request.command.includes('--output-format')).at(-1)
    expect(secondQwen?.command).toContain('--resume')
    expect(second.filter(item => item.event.kind === 'text-delta').map(item => item.event)).toEqual([{ kind: 'text-delta', text: 'second' }])
  })
})
