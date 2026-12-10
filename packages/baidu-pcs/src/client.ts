/** Dependency-free Baidu Netdisk PCS client used by the group backup worker. */

import { createHash } from 'node:crypto'
import { open, stat as statFile } from 'node:fs/promises'
import { basename, dirname, posix } from 'node:path'
import { BaiduPcsError } from './errors.js'
import type {
  BaiduDownloadOptions,
  BaiduDownloadResult,
  BaiduListOptions,
  BaiduListPage,
  BaiduPcsClientOptions,
  BaiduQuota,
  BaiduRemoteFile,
  BaiduUploadOptions,
  BaiduUploadResult,
  BaiduUserInfo,
} from './types.js'

const DEFAULT_API_BASE = 'https://pan.baidu.com/rest/2.0/xpan'
const DEFAULT_UPLOAD_BASE = 'https://d.pcs.baidu.com/rest/2.0/pcs/superfile2'
const DEFAULT_QUOTA_BASE = 'https://pan.baidu.com/api/quota'
const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024
const MAX_CHUNK_SIZE = 16 * 1024 * 1024

interface RawResponse {
  readonly errno?: number
  readonly request_id?: string
  readonly [key: string]: unknown
}

interface FileMetaResponse extends RawResponse {
  readonly list?: readonly {
    readonly fs_id?: number
    readonly path?: string
    readonly filename?: string
    readonly isdir?: number
    readonly size?: number
    readonly md5?: string
    readonly server_mtime?: number
    readonly local_mtime?: number
    readonly dlink?: string
  }[]
}

interface UploadCreateResponse extends RawResponse {
  readonly fs_id?: number
  readonly path?: string
  readonly size?: number
  readonly md5?: string
}

interface UploadPrecreateResponse extends RawResponse {
  readonly uploadid?: string
  readonly block_list?: readonly number[]
}

function requiredPath(value: string, field: string): string {
  const text = value.trim()
  if (text === '') throw new Error(`${field} must not be empty`)
  if (!text.startsWith('/')) throw new Error(`${field} must be absolute`)
  if (text.includes('\u0000')) throw new Error(`${field} must not contain NUL bytes`)
  const normalized = posix.normalize(text)
  if (normalized !== text.replace(/\/+$/, '') && !(text === '/' && normalized === '/')) {
    throw new Error(`${field} must be normalized`)
  }
  if (normalized.split('/').includes('..')) throw new Error(`${field} must not contain '..'`)
  return normalized
}

function remoteName(remotePath: string): string {
  return posix.basename(remotePath)
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason)
      return
    }
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason)
    }, { once: true })
  })
}

function fileFromRaw(item: NonNullable<FileMetaResponse['list']>[number]): BaiduRemoteFile | undefined {
  if (typeof item.fs_id !== 'number' || typeof item.path !== 'string') return undefined
  return {
    fsId: item.fs_id,
    path: item.path,
    name: item.filename?.trim() || posix.basename(item.path),
    isDirectory: item.isdir === 1,
    size: typeof item.size === 'number' ? item.size : 0,
    ...(item.md5?.trim() ? { md5: item.md5.trim() } : {}),
    ...(typeof item.server_mtime === 'number' ? { serverMtime: item.server_mtime } : {}),
    ...(typeof item.local_mtime === 'number' ? { localMtime: item.local_mtime } : {}),
  }
}

function retryableError(error: unknown): boolean {
  return error instanceof BaiduPcsError && error.retryable
}

export class BaiduPcsClient {
  private readonly tokenProvider: BaiduPcsClientOptions['tokenProvider']
  private readonly fetchImpl: typeof fetch
  private readonly apiBaseUrl: string
  private readonly uploadBaseUrl: string
  private readonly quotaBaseUrl: string
  private readonly userAgent: string
  private readonly maxRetries: number
  private readonly retryDelayMs: number

  constructor(options: BaiduPcsClientOptions) {
    this.tokenProvider = options.tokenProvider
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE).replace(/\/+$/, '')
    this.uploadBaseUrl = options.uploadBaseUrl ?? DEFAULT_UPLOAD_BASE
    this.quotaBaseUrl = options.quotaBaseUrl ?? DEFAULT_QUOTA_BASE
    this.userAgent = options.userAgent ?? 'pan.baidu.com'
    this.maxRetries = Math.max(0, Math.trunc(options.maxRetries ?? 3))
    this.retryDelayMs = Math.max(0, Math.trunc(options.retryDelayMs ?? 500))
  }

  async getQuota(signal?: AbortSignal): Promise<BaiduQuota> {
    const payload = await this.requestJson<RawResponse>(
      token => `${this.quotaBaseUrl}?access_token=${encodeURIComponent(token)}&checkfree=1&checkexpire=1`,
      { signal: signal ?? null },
    )
    const total = Number(payload.total)
    const used = Number(payload.used)
    const free = Number(payload.free)
    if (!Number.isFinite(total) || total < 0 || !Number.isFinite(used) || used < 0) {
      throw new BaiduPcsError('Baidu quota response is missing total/used fields', {
        code: 'invalid_response',
        ...(payload.request_id === undefined ? {} : { requestId: payload.request_id }),
      })
    }
    return {
      totalBytes: total,
      usedBytes: used,
      ...(Number.isFinite(free) && free >= 0 ? { freeBytes: free } : {}),
      ...(Number.isFinite(Number(payload.expire)) && Number(payload.expire) > 0 ? { expiresAt: Number(payload.expire) } : {}),
    }
  }

  async getUserInfo(signal?: AbortSignal): Promise<BaiduUserInfo> {
    const url = new URL(`${this.apiBaseUrl}/nas`)
    url.searchParams.set('method', 'uinfo')
    url.searchParams.set('vip_version', 'v2')
    const payload = await this.requestJson<RawResponse>(
      token => {
        url.searchParams.set('access_token', token)
        return url.toString()
      },
      { signal: signal ?? null },
    )
    return {
      ...(typeof payload.baidu_name === 'string' && payload.baidu_name.trim() !== '' ? { baiduName: payload.baidu_name.trim() } : {}),
      ...(typeof payload.netdisk_name === 'string' && payload.netdisk_name.trim() !== '' ? { netdiskName: payload.netdisk_name.trim() } : {}),
      ...(typeof payload.vip_type === 'number' ? { vipType: payload.vip_type } : {}),
      ...(typeof payload.avatar_url === 'string' && payload.avatar_url.trim() !== '' ? { avatarUrl: payload.avatar_url.trim() } : {}),
    }
  }

  async listDir(path: string, options: BaiduListOptions = {}): Promise<BaiduListPage> {
    const directory = requiredPath(path, 'directory')
    const start = Math.max(0, Math.trunc(options.start ?? 0))
    const limit = Math.max(1, Math.min(10_000, Math.trunc(options.limit ?? 1000)))
    const order = options.order ?? 'time'
    const payload = await this.requestJson<FileMetaResponse & { readonly has_more?: number; readonly cursor?: number }>(
      token => {
        const url = new URL(`${this.apiBaseUrl}/file`)
        url.searchParams.set('method', 'list')
        url.searchParams.set('access_token', token)
        url.searchParams.set('dir', directory)
        url.searchParams.set('start', String(start))
        url.searchParams.set('limit', String(limit))
        url.searchParams.set('order', order)
        url.searchParams.set('desc', options.descending === false ? '0' : '1')
        url.searchParams.set('folder', options.folderOnly === true ? '1' : '0')
        return url.toString()
      },
      { signal: options.signal ?? null },
    )
    const entries = (payload.list ?? []).flatMap(item => {
      const file = fileFromRaw(item)
      return file === undefined ? [] : [file]
    })
    return {
      entries,
      hasMore: payload.has_more === 1,
      ...(typeof payload.cursor === 'number' ? { cursor: payload.cursor } : {}),
    }
  }

  async stat(path: string, signal?: AbortSignal): Promise<BaiduRemoteFile | undefined> {
    const normalized = requiredPath(path, 'path')
    if (normalized === '/') return undefined
    const parent = dirname(normalized).replace(/\\/g, '/')
    const name = basename(normalized)
    let start = 0
    while (true) {
      const page = await this.listDir(parent === '.' ? '/' : parent, { start, limit: 1000, ...(signal === undefined ? {} : { signal }) })
      const match = page.entries.find(item => item.name === name)
      if (match !== undefined) return match
      if (!page.hasMore) return undefined
      start = page.cursor ?? start + page.entries.length
    }
  }

  async createDirectory(path: string, signal?: AbortSignal): Promise<void> {
    const normal = requiredPath(path, 'path')
    if (normal === '/') return
    const parts = normal.split('/').filter(part => part !== '')
    let current = ''
    for (const part of parts) {
      current += `/${part}`
      const existing = await this.stat(current, signal)
      if (existing !== undefined) {
        if (!existing.isDirectory) throw new BaiduPcsError(`Baidu path is not a directory: ${current}`, { code: 'not_directory' })
        continue
      }
      await this.requestJson<RawResponse>(
        token => `${this.apiBaseUrl}/file?method=create&access_token=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          signal: signal ?? null,
          body: new URLSearchParams({
            path: current,
            isdir: '1',
            rtype: '1',
            size: '0',
            block_list: '[]',
          }),
        },
      )
    }
  }

  async uploadFile(localPath: string, remotePath: string, options: BaiduUploadOptions = {}): Promise<BaiduUploadResult> {
    const normalizedRemote = requiredPath(remotePath, 'remotePath')
    const info = await statFile(localPath)
    if (!info.isFile()) throw new Error('local upload source must be a file')
    const chunkSize = Math.max(4, Math.min(MAX_CHUNK_SIZE, Math.trunc(options.chunkSize ?? DEFAULT_CHUNK_SIZE)))
    const chunks = await this.hashChunks(localPath, info.size, chunkSize, options.signal)
    const parent = dirname(normalizedRemote).replace(/\\/g, '/')
    await this.createDirectory(parent === '.' ? '/' : parent, options.signal)
    const uploaded = await this.requestJson<UploadPrecreateResponse>(
      token => `${this.apiBaseUrl}/file?method=precreate&access_token=${encodeURIComponent(token)}`,
      {
        method: 'POST',
        signal: options.signal ?? null,
        body: new URLSearchParams({
          path: normalizedRemote,
          size: String(info.size),
          rtype: String(options.rType ?? 1),
          isdir: '0',
          autoinit: '1',
          block_list: JSON.stringify(chunks.map(chunk => chunk.md5)),
        }),
      },
    )
    const uploadId = uploaded.uploadid?.trim()
    if (uploadId === undefined || uploadId === '') {
      throw new BaiduPcsError('Baidu precreate response did not include uploadid', {
        code: 'invalid_response',
        ...(uploaded.request_id === undefined ? {} : { requestId: uploaded.request_id }),
      })
    }
    const requestedParts = uploaded.block_list === undefined || uploaded.block_list.length === 0
      ? chunks.map((_, index) => index)
      : uploaded.block_list.map(part => Number(part)).filter(part => Number.isInteger(part) && part >= 0 && part < chunks.length)
    let uploadedBytes = 0
    for (const partSeq of requestedParts) {
      const chunk = chunks[partSeq]
      if (chunk === undefined) continue
      await this.uploadPart(localPath, chunk, partSeq, normalizedRemote, uploadId, options.signal)
      uploadedBytes += chunk.bytes
      options.onProgress?.(uploadedBytes, info.size)
    }
    const created = await this.requestJson<UploadCreateResponse>(
      token => `${this.apiBaseUrl}/file?method=create&access_token=${encodeURIComponent(token)}`,
      {
        method: 'POST',
        signal: options.signal ?? null,
        body: new URLSearchParams({
          path: normalizedRemote,
          size: String(info.size),
          rtype: String(options.rType ?? 1),
          isdir: '0',
          uploadid: uploadId,
          block_list: JSON.stringify(chunks.map(chunk => chunk.md5)),
        }),
      },
    )
    return {
      remotePath: created.path?.trim() || normalizedRemote,
      size: typeof created.size === 'number' ? created.size : info.size,
      ...(typeof created.fs_id === 'number' ? { fsId: created.fs_id } : {}),
      ...(created.md5?.trim() ? { md5: created.md5.trim() } : {}),
    }
  }

  async downloadFile(remotePath: string, localPath: string, options: BaiduDownloadOptions = {}): Promise<BaiduDownloadResult> {
    const normalized = requiredPath(remotePath, 'remotePath')
    const file = await this.stat(normalized, options.signal)
    if (file === undefined) throw new BaiduPcsError(`Baidu file not found: ${normalized}`, { code: 'not_found' })
    const meta = await this.requestJson<FileMetaResponse>(
      token => {
        const url = new URL(`${this.apiBaseUrl}/multimedia`)
        url.searchParams.set('method', 'filemetas')
        url.searchParams.set('access_token', token)
        url.searchParams.set('fsids', JSON.stringify([file.fsId]))
        url.searchParams.set('dlink', '1')
        return url.toString()
      },
      { signal: options.signal ?? null },
    )
    const dlink = meta.list?.[0]?.dlink?.trim()
    if (dlink === undefined || dlink === '') throw new BaiduPcsError('Baidu filemetas response did not include a download link', { code: 'invalid_response' })
    const accessToken = await this.tokenProvider.getAccessToken()
    const url = new URL(dlink)
    url.searchParams.set('access_token', accessToken)
    let response: Response
    try {
      response = await this.fetchImpl(url, { signal: options.signal ?? null, headers: { 'user-agent': this.userAgent } })
    } catch (error) {
      throw new BaiduPcsError('Baidu download request failed', { code: 'transport_error', retryable: true, cause: error })
    }
    if (!response.ok || response.body === null) {
      throw new BaiduPcsError(`Baidu download failed with HTTP ${String(response.status)}`, {
        code: 'download_failed',
        httpStatus: response.status,
        retryable: response.status >= 500 || response.status === 429,
      })
    }
    const handle = await open(localPath, 'wx', 0o600)
    let downloaded = 0
    try {
      const reader = response.body.getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const buffer = Buffer.from(value)
        await handle.write(buffer)
        downloaded += buffer.byteLength
        options.onProgress?.(downloaded, file.size)
      }
    } finally {
      await handle.close()
    }
    if (downloaded !== file.size) {
      throw new BaiduPcsError(`Baidu download size mismatch for ${normalized}: expected ${String(file.size)}, got ${String(downloaded)}`, {
        code: 'download_failed',
        retryable: true,
      })
    }
    return { remotePath: normalized, localPath, bytes: downloaded }
  }

  async delete(path: string, signal?: AbortSignal): Promise<void> {
    const normalized = requiredPath(path, 'path')
    await this.requestJson<RawResponse>(
      token => `${this.apiBaseUrl}/file?method=delete&access_token=${encodeURIComponent(token)}`,
      {
        method: 'POST',
        signal: signal ?? null,
        body: new URLSearchParams({ path: normalized }),
      },
    )
  }

  private async hashChunks(localPath: string, totalBytes: number, chunkSize: number, signal?: AbortSignal): Promise<Array<{ readonly offset: number; readonly bytes: number; readonly md5: string }>> {
    const handle = await open(localPath, 'r')
    const chunks: Array<{ readonly offset: number; readonly bytes: number; readonly md5: string }> = []
    try {
      const buffer = Buffer.allocUnsafe(chunkSize)
      let offset = 0
      while (offset < totalBytes) {
        if (signal?.aborted === true) throw signal.reason
        const expected = Math.min(chunkSize, totalBytes - offset)
        const { bytesRead } = await handle.read(buffer, 0, expected, offset)
        if (bytesRead <= 0) throw new Error('unexpected EOF while hashing upload chunks')
        const chunk = buffer.subarray(0, bytesRead)
        chunks.push({
          offset,
          bytes: bytesRead,
          md5: createHash('md5').update(chunk).digest('hex'),
        })
        offset += bytesRead
      }
    } finally {
      await handle.close()
    }
    return chunks
  }

  private async uploadPart(
    localPath: string,
    chunk: { readonly offset: number; readonly bytes: number },
    partSeq: number,
    remotePath: string,
    uploadId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const handle = await open(localPath, 'r')
    let chunkData: Buffer
    try {
      chunkData = Buffer.allocUnsafe(chunk.bytes)
      const { bytesRead } = await handle.read(chunkData, 0, chunk.bytes, chunk.offset)
      if (bytesRead !== chunk.bytes) throw new Error('unexpected EOF while reading upload chunk')
    } finally {
      await handle.close()
    }
    const url = new URL(this.uploadBaseUrl)
    url.searchParams.set('method', 'upload')
    url.searchParams.set('type', 'tmpfile')
    url.searchParams.set('path', remotePath)
    url.searchParams.set('uploadid', uploadId)
    url.searchParams.set('partseq', String(partSeq))
    const accessToken = await this.tokenProvider.getAccessToken()
    url.searchParams.set('access_token', accessToken)
    const form = new FormData()
    const bytes = new Uint8Array(chunkData.buffer, chunkData.byteOffset, chunkData.byteLength)
    form.append('file', new Blob([bytes]), 'chunk.bin')
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        signal: signal ?? null,
        headers: { 'user-agent': this.userAgent },
        body: form,
      })
    } catch (error) {
      throw new BaiduPcsError('Baidu chunk upload request failed', { code: 'transport_error', retryable: true, cause: error })
    }
    if (!response.ok) {
      throw new BaiduPcsError(`Baidu chunk upload failed with HTTP ${String(response.status)}`, {
        code: 'upload_failed',
        httpStatus: response.status,
        retryable: response.status >= 500 || response.status === 429,
      })
    }
    const payload = await this.parseJson<RawResponse>(response)
    if (payload.errno !== undefined && payload.errno !== 0) {
      throw new BaiduPcsError(`Baidu chunk upload failed with errno ${String(payload.errno)}`, {
        code: 'upload_failed',
        errno: payload.errno,
        ...(payload.request_id === undefined ? {} : { requestId: payload.request_id }),
      })
    }
  }

  private async requestJson<T extends RawResponse>(buildUrl: (token: string) => string, init: RequestInit = {}): Promise<T> {
    let lastError: unknown
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        const accessToken = await this.tokenProvider.getAccessToken()
        const response = await this.fetchImpl(buildUrl(accessToken), {
          ...init,
          headers: {
            accept: 'application/json',
            'user-agent': this.userAgent,
            ...(init.body instanceof URLSearchParams ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
            ...init.headers,
          },
        })
        if (response.status === 429 || response.status >= 500) {
          throw new BaiduPcsError(`Baidu API returned HTTP ${String(response.status)}`, {
            code: 'http_error',
            httpStatus: response.status,
            retryable: true,
          })
        }
        const payload = await this.parseJson<T>(response)
        if (!response.ok) {
          throw new BaiduPcsError(`Baidu API returned HTTP ${String(response.status)}`, {
            code: 'http_error',
            httpStatus: response.status,
            ...(payload.errno === undefined ? {} : { errno: payload.errno }),
            ...(payload.request_id === undefined ? {} : { requestId: payload.request_id }),
          })
        }
        if (payload.errno !== undefined && payload.errno !== 0) {
          throw new BaiduPcsError(`Baidu API returned errno ${String(payload.errno)}`, {
            code: payload.errno === -6 ? 'auth_required' : 'api_error',
            ...(payload.errno === undefined ? {} : { errno: payload.errno }),
            ...(payload.request_id === undefined ? {} : { requestId: payload.request_id }),
            retryable: payload.errno === -1,
          })
        }
        return payload
      } catch (error) {
        lastError = error
        if (!retryableError(error) || attempt >= this.maxRetries) break
        await delay(this.retryDelayMs * (attempt + 1), init.signal ?? undefined)
      }
    }
    if (lastError instanceof BaiduPcsError) throw lastError
    throw new BaiduPcsError('Baidu API request failed', { code: 'transport_error', retryable: true, cause: lastError })
  }

  private async parseJson<T>(response: Response): Promise<T> {
    try {
      return await response.json() as T
    } catch (error) {
      throw new BaiduPcsError(`Baidu API returned non-JSON response (HTTP ${String(response.status)})`, {
        code: 'invalid_response',
        httpStatus: response.status,
        retryable: response.status >= 500 || response.status === 429,
        cause: error,
      })
    }
  }
}
