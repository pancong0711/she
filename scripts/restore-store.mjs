#!/usr/bin/env node
/** Offline SQLite store restore helper. Stop core/companion before running. */

import { chmod, copyFile, mkdir, rm, stat } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { dirname, resolve } from 'node:path'

function argsOf(argv) {
  const out = {}
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (!arg?.startsWith('--')) continue
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) out[arg.slice(2)] = true
    else { out[arg.slice(2)] = next; index += 1 }
  }
  return out
}

const args = argsOf(process.argv.slice(2))
const backup = typeof args.backup === 'string' ? resolve(args.backup) : undefined
const db = typeof args.db === 'string' ? resolve(args.db) : undefined
if (backup === undefined || db === undefined) {
  console.error('usage: node scripts/restore-store.mjs --backup <backup.db> --db <she.db> --yes')
  process.exit(2)
}
if (args.yes !== true) {
  console.error('restore is destructive: stop core/companion, verify the backup, then pass --yes')
  process.exit(2)
}
await stat(backup)
const check = new DatabaseSync(backup, { readOnly: true })
try {
  const row = check.prepare('PRAGMA integrity_check').get()
  const result = row ? Object.values(row)[0] : undefined
  if (result !== 'ok') throw new Error(`backup integrity check failed: ${String(result)}`)
} finally {
  check.close()
}
await mkdir(dirname(db), { recursive: true, mode: 0o700 })
const safety = `${db}.safety-${new Date().toISOString().replace(/[:.]/g, '-')}`
try {
  await copyFile(db, safety)
  await chmod(safety, 0o600)
  console.log(`safety copy: ${safety}`)
} catch (error) {
  if (error?.code !== 'ENOENT') throw error
}
await copyFile(backup, db)
await chmod(db, 0o600)
for (const suffix of ['-wal', '-shm']) await rm(`${db}${suffix}`, { force: true })
console.log(`restored: ${backup} -> ${db}`)
console.log('start core and verify with: she status && she store integrity')
