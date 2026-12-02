#!/usr/bin/env node
/** Start an unpacked core bundle and verify both control-plane and broker health. */

import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const bundleRoot = resolve(String(process.argv[2] ?? ''))
if (bundleRoot === '') {
  process.stderr.write('usage: node scripts/smoke-core-bundle.mjs <unpacked-core-bundle-dir>\n')
  process.exit(2)
}
const root = await mkdtemp(join(tmpdir(), 'she-core-smoke-'))
const runDir = join(root, 'run')
const home = join(root, 'home')
const state = join(root, 'state')
const config = join(root, 'config')
const controlSocket = join(runDir, 'control.sock')
const brokerSocket = join(runDir, 'broker.sock')
const version = (await readFile(join(bundleRoot, 'VERSION'), 'utf8')).trim()
let child
let output = ''

function requestJson(socketPath, path) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = request({ socketPath, path, method: 'GET', headers: { accept: 'application/json' }, timeout: 2_000 }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(Buffer.from(chunk)))
      response.on('end', () => {
        try { resolvePromise(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
        catch (error) { rejectPromise(error) }
      })
    })
    req.on('timeout', () => req.destroy(new Error('health request timeout')))
    req.on('error', rejectPromise)
    req.end()
  })
}

async function waitForHealth(socketPath, label, expectedVersion) {
  const deadline = Date.now() + 15_000
  let lastError
  while (Date.now() < deadline) {
    if (child?.exitCode !== null && child?.exitCode !== undefined) {
      throw new Error(`${label} child exited with code ${String(child.exitCode)}\n${output.slice(-8_000)}`)
    }
    try {
      const health = await requestJson(socketPath, '/v1/health')
      if (health?.status === 'ok' || health?.status === 'degraded') {
        if (typeof health.version === 'string' && health.version !== expectedVersion) {
          throw new Error(`${label} reported version ${health.version}, expected ${expectedVersion}`)
        }
        return health
      }
      lastError = new Error(`${label} health status ${String(health?.status)}`)
    } catch (error) {
      lastError = error
    }
    await new Promise(resolvePromise => setTimeout(resolvePromise, 250))
  }
  throw new Error(`${label} did not become healthy: ${lastError instanceof Error ? lastError.message : String(lastError)}\n${output.slice(-8_000)}`)
}

try {
  child = spawn(process.platform === 'win32' ? 'cmd' : 'bash', [
    process.platform === 'win32' ? join(bundleRoot, 'run-core.cmd') : join(bundleRoot, 'run-core.sh'),
  ], {
    cwd: bundleRoot,
    env: {
      ...process.env,
      SHE_HOME: home,
      SHE_RUNTIME_DIR: runDir,
      SHE_STATE_HOME: state,
      SHE_CONFIG_HOME: config,
      SHE_DB_PATH: join(state, 'she.db'),
      SHE_WORKER_ENABLED: '0',
      SHE_SCHEDULER_ENABLED: '0',
      SHE_MODEL_PROXY_ENABLED: '0',
      SHE_CONTROL_SOCKET: controlSocket,
      SHE_BROKER_SOCKET: brokerSocket,
      SHE_TOKEN_FILE: join(config, 'token'),
      SHE_BROKER_TOKEN_FILE: join(config, 'broker-token'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', chunk => { output += chunk.toString('utf8') })
  child.stderr.on('data', chunk => { output += chunk.toString('utf8') })
  const control = await waitForHealth(controlSocket, 'control-plane', version)
  const broker = await waitForHealth(brokerSocket, 'broker', version)
  process.stdout.write(`core bundle smoke ok: ${version} (control=${String(control.status)}, broker=${String(broker.status)})\n`)
} finally {
  if (child !== undefined && child.exitCode === null) {
    child.kill('SIGTERM')
    await new Promise(resolvePromise => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolvePromise() }, 3_000)
      child.once('exit', () => { clearTimeout(timer); resolvePromise() })
    })
  }
  await rm(root, { recursive: true, force: true }).catch(() => undefined)
}
