/** User-selectable Baidu remote roots are constrained to the app-accessible folder. */

import { posix } from 'node:path'

export const BAIDU_REMOTE_ROOT_PREFIX = '/apps/RemoteSync'

export function normalizeBaiduRemoteRoot(input: string): string {
  const text = input.trim()
  if (text === '') throw new Error('Baidu remote root must not be empty')
  if (!text.startsWith('/')) throw new Error('Baidu remote root must be absolute')
  if (text.includes('\u0000')) throw new Error('Baidu remote root must not contain NUL bytes')
  const normalized = posix.normalize(text).replace(/\/+$/, '') || '/'
  if (normalized !== text.replace(/\/+$/, '') && !(text === '/' && normalized === '/')) {
    throw new Error('Baidu remote root must be normalized')
  }
  if (normalized !== BAIDU_REMOTE_ROOT_PREFIX && !normalized.startsWith(`${BAIDU_REMOTE_ROOT_PREFIX}/`)) {
    throw new Error(`Baidu remote root must be under ${BAIDU_REMOTE_ROOT_PREFIX}`)
  }
  return normalized
}

export function isBaiduRemotePathUnderRoot(remoteRoot: string, remotePath: string): boolean {
  const root = normalizeBaiduRemoteRoot(remoteRoot)
  const path = posix.normalize(remotePath).replace(/\/+$/, '') || '/'
  return path === root || path.startsWith(`${root}/`)
}
