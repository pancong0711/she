#!/usr/bin/env node
/** Stable core-bundle entrypoint used by she-companion. */

import { spawn } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const nodeBin = process.execPath
const children = []
let shuttingDown = false
const bundleVersion = await readFile(resolve(here, 'VERSION'), 'utf8').then(value => value.trim()).catch(() => process.env.SHE_VERSION?.trim() || '0.0.0')
// The companion only starts run-core on the local machine and binds its API to
// loopback. That local launch boundary is an explicit authenticated principal;
// connector callbacks still use signed actor assertions and take precedence.
const localApprovalPrincipalId = process.env.SHE_APPROVAL_PRINCIPAL_ID?.trim() || 'pwa:local-user'

async function findEntry(label, explicit, bundledName, devRelativePath) {
  const candidates = explicit
    ? [resolve(explicit)]
    : [resolve(here, bundledName), resolve(here, devRelativePath)]
  for (const candidate of candidates) {
    const info = await stat(candidate).catch(() => undefined)
    if (info !== undefined && info.isFile()) return candidate
  }
  throw new Error(`${label} entrypoint not found; tried: ${candidates.join(', ')}`)
}

function start(label, entry) {
  const child = spawn(nodeBin, [entry], {
    cwd: here,
    env: {
      ...process.env,
      SHE_VERSION: bundleVersion,
      SHE_APPROVAL_PRINCIPAL_ID: localApprovalPrincipalId,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  const record = { label, child, exited: false }
  children.push(record)
  child.on('error', error => {
    record.exited = true
    process.stderr.write(`[run-core] ${label} spawn failed: ${error.message}\n`)
    void shutdown(1)
  })
  child.on('exit', (code, signal) => {
    record.exited = true
    if (shuttingDown) return
    process.stderr.write(`[run-core] ${label} exited code=${String(code)} signal=${String(signal)}\n`)
    void shutdown(code === 0 ? 1 : code ?? 1)
  })
  return child
}

async function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  for (const record of children) {
    if (!record.exited) record.child.kill('SIGTERM')
  }
  await new Promise(resolvePromise => setTimeout(resolvePromise, 300))
  // child.killed is true as soon as SIGTERM is sent, not when the process has
  // exited. Use the recorded exit state so a slow control-plane/broker child is
  // actually SIGKILLed before the wrapper exits and releases the companion.
  for (const record of children) {
    if (!record.exited) record.child.kill('SIGKILL')
  }
  await new Promise(resolvePromise => setTimeout(resolvePromise, 100))
  process.exit(code)
}

async function main() {
  const controlPlaneEntry = process.env.SHE_CORE_SKIP_CONTROL_PLANE === '1'
    ? undefined
    : await findEntry('control plane', process.env.SHE_CONTROL_PLANE_ENTRY, 'control-plane.mjs', 'apps/control-plane/dist/main.js')
  const brokerEntry = process.env.SHE_CORE_SKIP_BROKER === '1'
    ? undefined
    : await findEntry('broker', process.env.SHE_BROKER_ENTRY, 'broker.mjs', 'apps/broker/dist/main.js')
  if (controlPlaneEntry !== undefined) start('control-plane', controlPlaneEntry)
  if (brokerEntry !== undefined) start('broker', brokerEntry)
  process.stdout.write(`[run-core] started with companion contract (pid ${String(process.pid)})\n`)
  if (process.env.SHE_CORE_SKIP_CONTROL_PLANE === '1' && process.env.SHE_CORE_SKIP_BROKER === '1') {
    throw new Error('both control-plane and broker are disabled; nothing to run')
  }
}

process.once('SIGINT', () => void shutdown(0))
process.once('SIGTERM', () => void shutdown(0))

await main()
