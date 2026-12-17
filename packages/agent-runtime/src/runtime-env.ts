/** Shared environment parsing helpers for runtime sidecar entrypoints. */

import { delimiter } from 'node:path'

export function numberEnv(name: string, fallback: number, env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[name]?.trim()
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback
}

export function booleanEnv(name: string, fallback: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[name]?.trim().toLowerCase()
  if (raw === undefined || raw === '') return fallback
  if (raw === '1' || raw === 'true' || raw === 'yes') return true
  if (raw === '0' || raw === 'false' || raw === 'no') return false
  return fallback
}

export function pathListEnv(name: string, env: NodeJS.ProcessEnv = process.env): readonly string[] {
  return (env[name]?.trim() ?? '')
    .split(delimiter)
    .map(item => item.trim())
    .filter(item => item !== '')
}

export function trimmedEnv(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env[name]?.trim()
  return value === undefined || value === '' ? undefined : value
}
