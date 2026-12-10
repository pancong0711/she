/** Baidu Netdisk PCS/OAuth wire types and public client contracts. */

export interface BaiduOAuthToken {
  readonly accessToken: string
  readonly refreshToken: string
  readonly expiresIn: number
  readonly scope?: string
  readonly sessionKey?: string
  readonly sessionSecret?: string
}

export interface BaiduTokenProvider {
  getAccessToken(): Promise<string>
}

export interface BaiduQuota {
  readonly totalBytes: number
  readonly usedBytes: number
  readonly freeBytes?: number
  readonly expiresAt?: number
}

export interface BaiduUserInfo {
  readonly baiduName?: string
  readonly netdiskName?: string
  readonly vipType?: number
  readonly avatarUrl?: string
}

export interface BaiduRemoteFile {
  readonly fsId: number
  readonly path: string
  readonly name: string
  readonly isDirectory: boolean
  readonly size: number
  readonly md5?: string
  readonly serverMtime?: number
  readonly localMtime?: number
}

export interface BaiduListPage {
  readonly entries: readonly BaiduRemoteFile[]
  readonly hasMore: boolean
  readonly cursor?: number
}

export interface BaiduListOptions {
  readonly start?: number
  readonly limit?: number
  readonly order?: 'name' | 'time' | 'size'
  readonly descending?: boolean
  readonly folderOnly?: boolean
  readonly signal?: AbortSignal
}

export interface BaiduUploadOptions {
  readonly chunkSize?: number
  /** 1 = rename on collision, 3 = overwrite. Defaults to 1. */
  readonly rType?: 1 | 3
  readonly signal?: AbortSignal
  readonly onProgress?: (uploadedBytes: number, totalBytes: number) => void
}

export interface BaiduUploadResult {
  readonly remotePath: string
  readonly size: number
  readonly fsId?: number
  readonly md5?: string
}

export interface BaiduDownloadOptions {
  readonly signal?: AbortSignal
  readonly onProgress?: (downloadedBytes: number, totalBytes: number) => void
}

export interface BaiduDownloadResult {
  readonly remotePath: string
  readonly localPath: string
  readonly bytes: number
}

export interface BaiduPcsClientOptions {
  readonly tokenProvider: BaiduTokenProvider
  readonly fetchImpl?: typeof fetch
  readonly apiBaseUrl?: string
  readonly uploadBaseUrl?: string
  readonly quotaBaseUrl?: string
  readonly oauthBaseUrl?: string
  readonly userAgent?: string
  readonly maxRetries?: number
  readonly retryDelayMs?: number
}

export interface BaiduOAuthConfig {
  readonly clientId: string
  readonly clientSecret: string
  readonly redirectUri?: string
  readonly fetchImpl?: typeof fetch
  readonly oauthBaseUrl?: string
}

export interface BaiduOAuthTokenResponse {
  readonly access_token?: string
  readonly refresh_token?: string
  readonly expires_in?: number
  readonly scope?: string
  readonly session_key?: string
  readonly session_secret?: string
  readonly error?: string
  readonly error_description?: string
}
