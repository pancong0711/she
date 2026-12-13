import { isAbsolute, relative, resolve } from 'node:path'

export function normalizeLogicalRoot(value: string): string {
  const text = value.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (text === '') throw new Error('logicalRoot must not be empty')
  const parts = text.split('/')
  if (parts.some(part => part === '' || part === '.' || part === '..')) throw new Error('logicalRoot contains an unsafe segment')
  return text
}

export function safeJoin(root: string, relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/')
  if (normalized === '' || isAbsolute(normalized)) throw new Error('relative path must not be empty or absolute')
  const parts = normalized.split('/')
  if (parts.some(part => part === '' || part === '.' || part === '..')) throw new Error('relative path contains an unsafe segment')
  const target = resolve(root, ...parts)
  const rel = relative(resolve(root), target)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error('relative path escapes the snapshot root')
  return target
}
