/** Conservative default exclusions for workspace snapshots. */

export const DEFAULT_BACKUP_EXCLUDES = [
  'node_modules',
  '.pnpm-store',
  '.cache',
  '.vitest',
  '.turbo',
  'coverage',
  'dist',
  'build',
  '.she-restores',
  '.git/objects',
  '*.log',
  '*.tmp',
] as const

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`)
}

export function matchesBackupExclude(relativePath: string, patterns: readonly string[] = DEFAULT_BACKUP_EXCLUDES): boolean {
  const parts = relativePath.replace(/\\/g, '/').split('/').filter(part => part !== '')
  return parts.some(part => patterns.some(pattern => pattern.includes('/')
    ? globToRegExp(pattern).test(relativePath.replace(/\\/g, '/'))
    : globToRegExp(pattern).test(part)))
}
