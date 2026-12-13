import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BaiduOAuthClient, BaiduPcsClient, BaiduPcsError, normalizeBaiduRemoteRoot, isBaiduRemotePathUnderRoot, type BaiduTokenProvider } from '../src/index.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

function tokenProvider(value = 'access-token'): BaiduTokenProvider & { calls: number } {
  const provider = {
    calls: 0,
    async getAccessToken(): Promise<string> {
      provider.calls += 1
      return value
    },
  }
  return provider
}

describe('BaiduOAuthClient', () => {
  it('builds an encoded authorization URL and refreshes tokens', async () => {
    const calls: string[] = []
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      calls.push(String(input))
      return new Response(JSON.stringify({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        expires_in: 2592000,
        scope: 'basic netdisk',
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const oauth = new BaiduOAuthClient({ clientId: 'client-id', clientSecret: 'client-secret', fetchImpl })
    const url = new URL(oauth.authorizationUrl('state with spaces'))
    expect(url.searchParams.get('redirect_uri')).toBe('oob')
    expect(url.searchParams.get('state')).toBe('state with spaces')
    expect(url.searchParams.get('scope')).toBe('basic,netdisk')
    const token = await oauth.refresh('old-refresh')
    expect(token).toMatchObject({ accessToken: 'new-access', refreshToken: 'new-refresh', expiresIn: 2592000 })
    expect(calls[0]).toContain('grant_type=refresh_token')
  })

  it('surfaces OAuth errors without exposing the secret', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      error: 'invalid_grant',
      error_description: 'refresh token expired',
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
    const oauth = new BaiduOAuthClient({ clientId: 'client-id', clientSecret: 'client-secret', fetchImpl })
    await expect(oauth.refresh('expired')).rejects.toMatchObject({
      name: 'BaiduPcsError',
      code: 'invalid_grant',
      message: 'Baidu OAuth request failed with HTTP 200: refresh token expired',
    })
  })
})

describe('BaiduPcsClient', () => {
  it('uploads a file with MD5 block upload and reports progress', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-baidu-pcs-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const file = join(root, 'payload.txt')
    await writeFile(file, 'abcdefghi')
    const token = tokenProvider()
    const requests: Array<{ url: URL; init?: RequestInit }> = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      requests.push({ url, ...(init === undefined ? {} : { init }) })
      const method = url.searchParams.get('method')
      if (method === 'precreate') {
        return new Response(JSON.stringify({ errno: 0, uploadid: 'upload-1', block_list: [0, 1, 2], request_id: 'req-pre' }), { status: 200 })
      }
      if (method === 'upload') {
        return new Response(JSON.stringify({ errno: 0, md5: 'chunk-md5', request_id: 'req-part' }), { status: 200 })
      }
      if (method === 'create') {
        return new Response(JSON.stringify({ errno: 0, fs_id: 42, path: '/file.txt', size: 9, md5: 'file-md5', request_id: 'req-create' }), { status: 200 })
      }
      throw new Error(`unexpected request: ${url.toString()}`)
    }) as unknown as typeof fetch
    const client = new BaiduPcsClient({ tokenProvider: token, fetchImpl })
    const progress: number[] = []
    const result = await client.uploadFile(file, '/file.txt', {
      chunkSize: 4,
      onProgress: uploaded => progress.push(uploaded),
    })
    expect(result).toMatchObject({ remotePath: '/file.txt', size: 9, fsId: 42, md5: 'file-md5' })
    expect(progress).toEqual([4, 8, 9])
    expect(token.calls).toBe(5)
    const precreate = requests[0]
    expect(precreate?.url.searchParams.get('method')).toBe('precreate')
    const body = precreate?.init?.body
    expect(body).toBeInstanceOf(URLSearchParams)
    const blockList = JSON.parse((body as URLSearchParams).get('block_list') ?? '[]') as string[]
    expect(blockList).toHaveLength(3)
    expect(requests.filter(item => item.url.searchParams.get('method') === 'upload').map(item => item.url.searchParams.get('partseq'))).toEqual(['0', '1', '2'])
    const uploadBodies = requests.filter(item => item.url.searchParams.get('method') === 'upload').map(item => item.init?.body)
    expect(uploadBodies.every(item => item instanceof FormData)).toBe(true)
  })

  it('lists files with paging metadata', async () => {
    const token = tokenProvider('list-token')
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      expect(url.searchParams.get('method')).toBe('list')
      expect(url.searchParams.get('dir')).toBe('/apps')
      expect(url.searchParams.get('start')).toBe('20')
      expect(url.searchParams.get('limit')).toBe('10')
      return new Response(JSON.stringify({
        errno: 0,
        has_more: 1,
        cursor: 31,
        list: [
          { fs_id: 1, path: '/apps/a.txt', filename: 'a.txt', isdir: 0, size: 12, md5: 'abc' },
          { fs_id: 2, path: '/apps/dir', filename: 'dir', isdir: 1, size: 0 },
        ],
        request_id: 'req-list',
      }), { status: 200 })
    }) as unknown as typeof fetch
    const client = new BaiduPcsClient({ tokenProvider: token, fetchImpl })
    const page = await client.listDir('/apps', { start: 20, limit: 10 })
    expect(page.hasMore).toBe(true)
    expect(page.cursor).toBe(31)
    expect(page.entries.map(item => ({ name: item.name, directory: item.isDirectory, size: item.size }))).toEqual([
      { name: 'a.txt', directory: false, size: 12 },
      { name: 'dir', directory: true, size: 0 },
    ])
  })

  it('maps auth errors and rejects unsafe remote paths', async () => {
    const token = tokenProvider()
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ errno: -6, request_id: 'req-auth' }), { status: 200 })) as unknown as typeof fetch
    const client = new BaiduPcsClient({ tokenProvider: token, fetchImpl, maxRetries: 0 })
    await expect(client.getUserInfo()).rejects.toBeInstanceOf(BaiduPcsError)
    await expect(client.getUserInfo()).rejects.toMatchObject({ code: 'auth_required', errno: -6, requestId: 'req-auth' })
    await expect(client.listDir('/apps/../secret')).rejects.toThrow('normalized')
  })

  it('downloads a file with exclusive local creation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-baidu-pcs-download-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const token = tokenProvider()
    let call = 0
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      call += 1
      const url = new URL(String(input))
      if (call === 1) {
        expect(url.searchParams.get('method')).toBe('list')
        return new Response(JSON.stringify({
          errno: 0,
          list: [{ fs_id: 7, path: '/file.txt', filename: 'file.txt', isdir: 0, size: 5 }],
          request_id: 'req-list',
        }), { status: 200 })
      }
      if (call === 2) {
        expect(url.searchParams.get('method')).toBe('filemetas')
        return new Response(JSON.stringify({
          errno: 0,
          list: [{ fs_id: 7, path: '/file.txt', dlink: 'https://d.pcs.baidu.com/file/7' }],
          request_id: 'req-meta',
        }), { status: 200 })
      }
      expect(url.searchParams.get('access_token')).toBe('access-token')
      return new Response('hello', { status: 200 })
    }) as unknown as typeof fetch
    const client = new BaiduPcsClient({ tokenProvider: token, fetchImpl })
    const target = join(root, 'restored.txt')
    const result = await client.downloadFile('/file.txt', target)
    expect(result).toMatchObject({ remotePath: '/file.txt', bytes: 5 })
    expect(await readFile(target, 'utf8')).toBe('hello')
    await expect(client.downloadFile('/file.txt', target)).rejects.toThrow()
  })
})


describe('Baidu remote root policy', () => {
  it('only accepts normalized roots under /apps/RemoteSync', () => {
    expect(normalizeBaiduRemoteRoot('/apps/RemoteSync')).toBe('/apps/RemoteSync')
    expect(normalizeBaiduRemoteRoot('/apps/RemoteSync/team-a/')).toBe('/apps/RemoteSync/team-a')
    expect(() => normalizeBaiduRemoteRoot('/apps/RemoteSync/../escape')).toThrow('normalized')
    expect(() => normalizeBaiduRemoteRoot('/apps/RemoteSync2/team')).toThrow('must be under')
    expect(() => normalizeBaiduRemoteRoot('/team-a')).toThrow('must be under')
    expect(() => normalizeBaiduRemoteRoot('apps/RemoteSync/team')).toThrow('absolute')
  })

  it('checks remote paths against the selected root', () => {
    expect(isBaiduRemotePathUnderRoot('/apps/RemoteSync/team-a', '/apps/RemoteSync/team-a/snapshots/1')).toBe(true)
    expect(isBaiduRemotePathUnderRoot('/apps/RemoteSync/team-a', '/apps/RemoteSync/team-b/snapshots/1')).toBe(false)
  })
})
