import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, describe, expect, it } from 'vitest'

const children: ChildProcess[] = []
const cleanups: Array<() => Promise<void> | void> = []

function freePort(): Promise<number> {
  return new Promise((resolvePromise, rejectPromise) => {
    const probe = createNetServer()
    probe.once('error', rejectPromise)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      if (address === null || typeof address === 'string') {
        probe.close()
        rejectPromise(new Error('cannot allocate test port'))
        return
      }
      const port = address.port
      probe.close(error => error === undefined ? resolvePromise(port) : rejectPromise(error))
    })
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolvePromise => setTimeout(resolvePromise, ms))
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  await Promise.race([
    once(child, 'exit').then(() => undefined),
    sleep(3_000),
  ])
}

afterEach(async () => {
  for (const child of children.splice(0)) await stopChild(child)
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

describe('companion connector auto-start', () => {
  it('starts enabled companion-managed connectors once core is reachable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-connector-boot-'))
    cleanups.push(async () => rm(root, { recursive: true, force: true }))
    const sheHome = join(root, 'she')
    const configRoot = join(sheHome, 'config')
    const binDir = join(sheHome, 'bin')
    await mkdir(configRoot, { recursive: true })
    await mkdir(binDir, { recursive: true })

    const envFile = join(configRoot, 'feishu-owner.env')
    await writeFile(envFile, 'FEISHU4DSH_BACKEND=she\n', { mode: 0o600 })
    await chmod(envFile, 0o600)
    await writeFile(join(configRoot, 'connectors.json'), JSON.stringify({
      schema: 1,
      connectors: [{
        id: 'feishu-owner',
        channel: 'feishu',
        label: 'Owner',
        processMode: 'companion-managed',
        envFile,
        restartPolicy: 'on-failure',
        restartDelayMs: 2_000,
        capabilities: ['text.inbound', 'text.outbound', 'card.outbound'],
        enabled: true,
      }],
    }, null, 2), { mode: 0o600 })

    // Stand-in for the installed feishu4dsh-gateway wrapper.
    const fakeGateway = join(binDir, 'feishu4dsh-gateway')
    await writeFile(fakeGateway, '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 })
    await chmod(fakeGateway, 0o755)

    // The connector probes core once on startup. Offer a reachable fake
    // control-plane socket so the companion auto-start path runs immediately.
    const controlSocket = join(root, 'control.sock')
    const coreServer: HttpServer = createHttpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"ok":true,"value":{"protocolVersion":"gateway.v1"}}\n')
    })
    await new Promise<void>((resolvePromise, rejectPromise) => {
      coreServer.once('error', rejectPromise)
      coreServer.listen(controlSocket, () => resolvePromise())
    })
    cleanups.push(() => new Promise<void>(resolvePromise => coreServer.close(() => resolvePromise())))

    const port = await freePort()
    const child = spawn(process.execPath, ['apps/companion/server.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        SHE_HOME: sheHome,
        SHE_CONFIG_HOME: configRoot,
        SHE_STATE_HOME: join(sheHome, 'state'),
        SHE_RUNTIME_DIR: join(sheHome, 'run'),
        SHE_BIN_DIR: binDir,
        SHE_CONTROL_SOCKET: controlSocket,
        SHE_BROKER_SOCKET: join(root, 'missing-broker.sock'),
        SHE_PWA_PORT: String(port),
        SHE_PAIRING_TOKEN: 'connector-auto-start-test-token',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.push(child)
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const lines = createInterface({ input: child.stdout! })
      const timer = setTimeout(() => rejectPromise(new Error('companion did not start')), 10_000)
      lines.on('line', line => {
        if (line.includes('she-pwa listening')) {
          clearTimeout(timer)
          resolvePromise()
        }
      })
      child.once('exit', code => {
        clearTimeout(timer)
        rejectPromise(new Error(`companion exited before startup: ${String(code)}`))
      })
    })

    const base = `http://127.0.0.1:${port}`
    let processStatus: { running?: boolean; pid?: number | null } | undefined
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      const response = await fetch(`${base}/api/connectors/feishu-owner/process`)
      const payload = await response.json() as { ok: boolean; value?: { running?: boolean; pid?: number | null } }
      processStatus = payload.value
      if (processStatus?.running === true) break
      await sleep(50)
    }
    expect(processStatus?.running).toBe(true)
    expect(processStatus?.pid).toBeTypeOf('number')
    const pid = processStatus?.pid
    expect(() => process.kill(pid!, 0)).not.toThrow()

    await stopChild(child)
    children.splice(children.indexOf(child), 1)
    const stoppedDeadline = Date.now() + 3_000
    let running = true
    while (Date.now() < stoppedDeadline) {
      try {
        process.kill(pid!, 0)
        await sleep(25)
      } catch {
        running = false
        break
      }
    }
    expect(running).toBe(false)
  })
})
