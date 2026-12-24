import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getResult, invalidateQueries } from '../src/api/http.js'

function jsonResponse(value: unknown, etag?: string): Response {
  return new Response(JSON.stringify({ ok: true, value }), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      ...(etag === undefined ? {} : { etag }),
    },
  })
}

describe('PWA conditional GET revalidation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    vi.stubGlobal('window', {
      location: { hostname: '127.0.0.1', origin: 'http://127.0.0.1' },
    })
  })

  afterEach(() => {
    invalidateQueries()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('sends If-None-Match after TTL expiry and reuses the cached body on 304', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse([{ id: 'team-a' }], '"etag-v1"'))
      .mockResolvedValueOnce(new Response(null, { status: 304, headers: { etag: '"etag-v1"' } }))
      .mockResolvedValueOnce(jsonResponse([{ id: 'team-a' }, { id: 'team-b' }], '"etag-v2"'))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getResult<readonly { id: string }[]>('/v1/agent-groups'))
      .resolves.toEqual([{ id: 'team-a' }])
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).headers).toEqual({ accept: 'application/json' })

    // Fresh cache entries never touch the network.
    await getResult('/v1/agent-groups')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    vi.setSystemTime(7_000)
    await expect(getResult<readonly { id: string }[]>('/v1/agent-groups'))
      .resolves.toEqual([{ id: 'team-a' }])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect((fetchMock.mock.calls[1]?.[1] as RequestInit).headers).toEqual({
      accept: 'application/json',
      'if-none-match': '"etag-v1"',
    })

    // A post-mutation read cannot send the invalidated validator or reuse stale data.
    invalidateQueries()
    await expect(getResult<readonly { id: string }[]>('/v1/agent-groups'))
      .resolves.toEqual([{ id: 'team-a' }, { id: 'team-b' }])
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect((fetchMock.mock.calls[2]?.[1] as RequestInit).headers).toEqual({ accept: 'application/json' })
  })
})
