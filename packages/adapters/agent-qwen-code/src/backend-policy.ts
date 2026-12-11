/** Qwen Code 0 runtime backend selection and compatibility policy. */

export type QwenCode0Backend = 'acp' | 'daemon-http'

export function parseQwenCode0Backend(value: string | undefined): QwenCode0Backend | undefined {
  const normalized = (value?.trim() || 'acp').toLowerCase()
  if (normalized === 'acp') return 'acp'
  if (normalized === 'daemon-http' || normalized === 'http') return 'daemon-http'
  return undefined
}

/** daemon-http remains a compatibility escape hatch, not a recommended runtime. */
export function qwenCode0BackendDeprecationNotice(backend: QwenCode0Backend): string | undefined {
  if (backend !== 'daemon-http') return undefined
  return 'SHE_QWEN_CODE0_BACKEND=daemon-http is compatibility-only and serial; use the default ACP backend for parallel sessions and Team MCP.'
}
