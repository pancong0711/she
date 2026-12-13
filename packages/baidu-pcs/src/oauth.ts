/** Baidu OAuth authorization-code flow used by per-group backup connections. */

import { BaiduPcsError } from './errors.js'
import type { BaiduOAuthConfig, BaiduOAuthToken, BaiduOAuthTokenResponse } from './types.js'

const DEFAULT_OAUTH_BASE = 'https://openapi.baidu.com/oauth/2.0'

function oauthError(message: string, response: BaiduOAuthTokenResponse, cause?: unknown): BaiduPcsError {
  const detail = response.error_description?.trim()
  return new BaiduPcsError(detail === undefined || detail === '' ? message : `${message}: ${detail}`, {
    code: response.error?.trim() || 'oauth_error',
    cause,
  })
}

function toToken(response: BaiduOAuthTokenResponse): BaiduOAuthToken {
  const accessToken = response.access_token?.trim()
  const refreshToken = response.refresh_token?.trim()
  const expiresIn = Number(response.expires_in)
  if (accessToken === undefined || accessToken === '' || refreshToken === undefined || refreshToken === '') {
    throw oauthError('Baidu OAuth response did not include access_token and refresh_token', response)
  }
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw oauthError('Baidu OAuth response contained an invalid expires_in', response)
  }
  return {
    accessToken,
    refreshToken,
    expiresIn,
    ...(response.scope?.trim() ? { scope: response.scope.trim() } : {}),
    ...(response.session_key?.trim() ? { sessionKey: response.session_key.trim() } : {}),
    ...(response.session_secret?.trim() ? { sessionSecret: response.session_secret.trim() } : {}),
  }
}

/**
 * Minimal OAuth client. Token persistence is intentionally external so each
 * TeamGroup can hold an independent credential reference.
 */
export class BaiduOAuthClient {
  private readonly clientId: string
  private readonly clientSecret: string
  private readonly redirectUri: string
  private readonly fetchImpl: typeof fetch
  private readonly oauthBaseUrl: string

  constructor(config: BaiduOAuthConfig) {
    this.clientId = config.clientId.trim()
    this.clientSecret = config.clientSecret.trim()
    this.redirectUri = config.redirectUri?.trim() || 'oob'
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch
    this.oauthBaseUrl = (config.oauthBaseUrl ?? DEFAULT_OAUTH_BASE).replace(/\/+$/, '')
    if (this.clientId === '') throw new Error('Baidu OAuth clientId must not be empty')
    if (this.clientSecret === '') throw new Error('Baidu OAuth clientSecret must not be empty')
  }

  /** Build the QR-code/authorization URL for one group connection attempt. */
  authorizationUrl(state: string): string {
    const normalizedState = state.trim()
    if (normalizedState === '') throw new Error('OAuth state must not be empty')
    const url = new URL(`${this.oauthBaseUrl}/authorize`)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('client_id', this.clientId)
    url.searchParams.set('redirect_uri', this.redirectUri)
    url.searchParams.set('scope', 'basic,netdisk')
    url.searchParams.set('qrcode', '1')
    url.searchParams.set('state', normalizedState)
    return url.toString()
  }

  async exchangeCode(code: string, redirectUri?: string): Promise<BaiduOAuthToken> {
    const normalizedCode = code.trim()
    if (normalizedCode === '') throw new Error('Baidu OAuth code must not be empty')
    return await this.requestToken({
      grant_type: 'authorization_code',
      code: normalizedCode,
      client_id: this.clientId,
      client_secret: this.clientSecret,
      redirect_uri: redirectUri?.trim() || this.redirectUri,
    })
  }

  async refresh(refreshToken: string): Promise<BaiduOAuthToken> {
    const normalized = refreshToken.trim()
    if (normalized === '') throw new Error('Baidu refresh token must not be empty')
    return await this.requestToken({
      grant_type: 'refresh_token',
      refresh_token: normalized,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    })
  }

  private async requestToken(params: Readonly<Record<string, string>>): Promise<BaiduOAuthToken> {
    const url = new URL(`${this.oauthBaseUrl}/token`)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        headers: { accept: 'application/json', 'user-agent': 'pan.baidu.com' },
      })
    } catch (error) {
      throw new BaiduPcsError('Baidu OAuth request failed', {
        code: 'oauth_transport_error',
        retryable: true,
        cause: error,
      })
    }
    let payload: BaiduOAuthTokenResponse
    try {
      payload = await response.json() as BaiduOAuthTokenResponse
    } catch (error) {
      throw new BaiduPcsError(`Baidu OAuth returned non-JSON response (HTTP ${String(response.status)})`, {
        code: 'oauth_invalid_response',
        httpStatus: response.status,
        retryable: response.status >= 500 || response.status === 429,
        cause: error,
      })
    }
    if (!response.ok || payload.error !== undefined) {
      throw oauthError(`Baidu OAuth request failed with HTTP ${String(response.status)}`, payload)
    }
    return toToken(payload)
  }
}
