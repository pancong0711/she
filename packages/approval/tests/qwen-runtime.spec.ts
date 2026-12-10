import { describe, expect, it } from 'vitest'
import { QwenPermissionRuntime } from '../src/qwen-runtime.js'

describe('QwenPermissionRuntime', () => {
  it('posts the selected option to the Qwen session permission endpoint', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const runtime = new QwenPermissionRuntime({
      baseUrl: 'http://127.0.0.1:4170/',
      sessionId: 'qwen-session/1',
      bearerToken: 'secret-token',
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), init: init ?? {} })
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })

    await runtime.replyPermission({
      approvalId: 'approval-1',
      permissionId: 'permission/1',
      optionId: 'allow-once',
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('http://127.0.0.1:4170/session/qwen-session%2F1/permission/permission%2F1')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.headers).toMatchObject({
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: 'Bearer secret-token',
    })
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow-once' },
    })
  })

  it('fails closed on non-2xx responses', async () => {
    const runtime = new QwenPermissionRuntime({
      baseUrl: 'http://127.0.0.1:4170',
      sessionId: 'session-1',
      fetchImpl: async () => new Response('denied', { status: 403 }),
    })
    await expect(runtime.replyPermission({
      approvalId: 'approval-1',
      permissionId: 'permission-1',
      optionId: 'allow-once',
    })).rejects.toMatchObject({ code: 'conflict' })
  })

  it('rejects empty session ids', () => {
    expect(() => new QwenPermissionRuntime({
      baseUrl: 'http://127.0.0.1:4170',
      sessionId: ' ',
    })).toThrow()
  })
})
