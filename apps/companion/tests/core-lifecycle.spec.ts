import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, describe, expect, it } from 'vitest'

const children = new Set<ChildProcess>()
const corePids = new Set<number>()
const cleanups: Array<() => Promise<void> | void> = []

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      if (address === null || typeof address === 'string') {
        probe.close()
        reject(new Error('cannot allocate test port'))
        return
      }
      const port = address.port
      probe.close(error => error === undefined ? resolve(port) : reject(error))
    })
  })
}

afterEach(async () => {
  for (const pid of corePids) {
    try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
  }
  corePids.clear()
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      await Promise.race([once(child, 'exit').catch(() => undefined), sleep(1_000)])
    }
  }
  children.clear()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function waitForListening(child: ChildProcess): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const lines = createInterface({ input: child.stdout! })
    const timer = setTimeout(() => reject(new Error('companion did not start')), 10_000)
    lines.on('line', line => {
      if (line.includes('she-pwa listening')) {
        clearTimeout(timer)
        resolve()
      }
    })
    child.once('exit', code => {
      clearTimeout(timer)
      reject(new Error(`companion exited before startup: ${String(code)}`))
    })
  })
}

async function waitForCoreReachable(base: string): Promise<{
  installed: { current: string | null }
  supervisor: { state: string; external: boolean; pid: number | null; logs: Array<{ text: string }> }
  controlPlane: { reachable: boolean }
  broker: { reachable: boolean }
}> {
  const deadline = Date.now() + 12_000
  let lastError = 'core did not become reachable'
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/api/core/status`)
      const payload = await response.json() as {
        ok: boolean
        value?: {
          installed: { current: string | null }
          supervisor: { state: string; external: boolean; pid: number | null; logs: Array<{ text: string }> }
          controlPlane: { reachable: boolean }
          broker: { reachable: boolean }
        }
      }
      if (payload.ok && payload.value?.controlPlane.reachable && payload.value.broker.reachable) {
        return payload.value
      }
      lastError = JSON.stringify(payload)
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
    await sleep(100)
  }
  throw new Error(`core did not become reachable: ${lastError}`)
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'she-core-lifecycle-'))
  cleanups.push(async () => rm(root, { recursive: true, force: true }))
  const sheHome = join(root, 'she')
  const versionDir = join(sheHome, 'core', 'versions', '0.9.9')
  const runDir = join(root, 'run')
  await mkdir(versionDir, { recursive: true })
  await mkdir(runDir, { recursive: true })
  await mkdir(join(sheHome, 'config'), { recursive: true })
  await mkdir(join(sheHome, 'state'), { recursive: true })
  await mkdir(join(sheHome, 'workspaces'), { recursive: true })
  await writeFile(join(versionDir, 'VERSION'), '0.9.9\n')
  await writeFile(join(versionDir, 'fake-core.mjs'), `
import { createServer } from 'node:http'
import { unlinkSync } from 'node:fs'
for (const socketPath of [process.env.SHE_CONTROL_SOCKET, process.env.SHE_BROKER_SOCKET].filter(Boolean)) {
  try { unlinkSync(socketPath) } catch {}
  createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"ok":true,"value":{"status":"ok"}}')
  }).listen(socketPath)
}
let n = 0
setInterval(() => {
  n += 1
  process.stdout.write(\`fake-core stdout \${n}\\n\`)
  process.stderr.write(\`fake-core stderr \${n}\\n\`)
}, 40)
process.on('SIGTERM', () => process.exit(0))
`)
  const entry = join(versionDir, 'run-core.sh')
  await writeFile(entry, `#!/usr/bin/env bash\nexec node "$(dirname "$0")/fake-core.mjs"\n`)
  await chmod(entry, 0o755)
  await symlink(join('versions', '0.9.9'), join(sheHome, 'core', 'current'))
  return {
    root,
    sheHome,
    controlSocket: join(runDir, 'control.sock'),
    brokerSocket: join(runDir, 'broker.sock'),
  }
}

async function startCompanion(
  paths: Awaited<ReturnType<typeof fixture>>,
  port: number,
): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['apps/companion/server.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      SHE_HOME: paths.sheHome,
      SHE_COMPANION_ROOT: join(paths.root, 'app'),
      SHE_CORE_ROOT: join(paths.sheHome, 'core'),
      SHE_CONFIG_HOME: join(paths.sheHome, 'config'),
      SHE_STATE_HOME: join(paths.sheHome, 'state'),
      SHE_WORKSPACE_ROOT: join(paths.sheHome, 'workspaces'),
      SHE_RUNTIME_DIR: join(paths.root, 'run'),
      SHE_CONTROL_SOCKET: paths.controlSocket,
      SHE_BROKER_SOCKET: paths.brokerSocket,
      SHE_PWA_PORT: String(port),
      SHE_PAIRING_TOKEN: 'core-lifecycle-test-token',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.add(child)
  await waitForListening(child)
  return child
}

describe('companion core lifecycle', () => {
  it('auto-starts installed core and keeps it alive across a companion restart', async () => {
    const paths = await fixture()
    const firstPort = await freePort()
    const first = await startCompanion(paths, firstPort)
    const firstBase = `http://127.0.0.1:${firstPort}`
    const initial = await waitForCoreReachable(firstBase)
    expect(initial.installed.current).toBe('0.9.9')
    expect(initial.supervisor.state).toBe('running')
    expect(initial.supervisor.external).toBe(false)
    expect(initial.supervisor.pid).toBeTypeOf('number')
    const corePid = initial.supervisor.pid!
    // The fake core writes periodically; wait for its durable log tail to appear.
    let sawCoreLog = false
    const logDeadline = Date.now() + 2_000
    while (Date.now() < logDeadline) {
      const response = await fetch(`${firstBase}/api/core/status`)
      const payload = await response.json() as { value?: { supervisor?: { logs?: Array<{ text: string }> } } }
      if (payload.value?.supervisor?.logs?.some(item => item.text.includes('fake-core')) === true) {
        sawCoreLog = true
        break
      }
      await sleep(25)
    }
    expect(sawCoreLog).toBe(true)
    corePids.add(corePid)

    // App Shell updates exit companion with code 75 while leaving core alive.
    // Killing the companion here reproduces the previous broken pipe closure.
    first.kill('SIGKILL')
    await once(first, 'exit')
    children.delete(first)
    await sleep(500)
    expect(() => process.kill(corePid, 0)).not.toThrow()

    const secondPort = await freePort()
    const second = await startCompanion(paths, secondPort)
    const recovered = await waitForCoreReachable(`http://127.0.0.1:${secondPort}`)
    expect(recovered.controlPlane.reachable).toBe(true)
    expect(recovered.broker.reachable).toBe(true)
    expect(recovered.supervisor.external).toBe(true)
    expect(recovered.supervisor.state).toBe('running')
    expect(() => process.kill(corePid, 0)).not.toThrow()

    second.kill('SIGKILL')
    await once(second, 'exit')
    children.delete(second)
  })
})
