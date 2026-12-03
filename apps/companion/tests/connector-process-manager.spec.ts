import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error dependency-free companion ESM helper
import { ConnectorProcessManager, resolveConnectorLaunch } from '../connector-process-manager.mjs'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(fn => fn())) })

class FakeChild extends EventEmitter {
  pid = 1234
  stdout = new PassThrough()
  stderr = new PassThrough()
  killed = false
  kill(signal) {
    this.killed = true
    this.emit('exit', null, signal)
    return true
  }
}

async function registry() {
  const dir = await mkdtemp(join(tmpdir(), 'she-connector-process-'))
  cleanup.push(async () => rm(dir, { recursive: true, force: true }))
  const envFile = join(dir, 'connector.env')
  await writeFile(envFile, 'APP_ID=x\n', { mode: 0o600 })
  await chmod(envFile, 0o600)
  const path = join(dir, 'connectors.json')
  await writeFile(path, JSON.stringify({
    schema: 1,
    connectors: [{
      id: 'feishu-owner', channel: 'feishu', label: 'Owner', processMode: 'companion-managed',
      envFile, restartPolicy: 'on-failure', restartDelayMs: 1_000, capabilities: ['text.inbound'], enabled: true,
    }],
  }))
  return { dir, path, envFile }
}

describe('ConnectorProcessManager', () => {
  it('resolves fixed launchers and starts/stops a companion-managed connector', async () => {
    const { path, envFile } = await registry()
    const child = new FakeChild()
    const calls = []
    const manager = new ConnectorProcessManager({
      registryPath: path,
      spawnImpl: (command, args, options) => { calls.push({ command, args, options }); return child },
      now: () => 100,
    })
    expect(resolveConnectorLaunch({
      id: 'feishu-owner', channel: 'feishu', processMode: 'companion-managed', envFile,
    })).toMatchObject({ command: 'feishu4dsh-gateway', args: ['--env-file', envFile] })
    expect(resolveConnectorLaunch({
      id: 'dingtalk-owner', channel: 'dingtalk', processMode: 'companion-managed', envFile,
    })).toMatchObject({ command: 'dingtalk4dsh-gateway', args: ['--env-file', envFile] })
    await expect(manager.start('feishu-owner')).resolves.toMatchObject({ id: 'feishu-owner', running: true, pid: 1234, startedAt: 100 })
    expect(calls[0]).toMatchObject({ command: 'feishu4dsh-gateway', args: ['--env-file', envFile] })
    await expect(manager.stop('feishu-owner')).resolves.toMatchObject({ running: false })
    expect(child.killed).toBe(true)
  })


  it('restarts an on-failure connector without restarting after intentional stop', async () => {
    const { path, envFile } = await registry()
    const children = [new FakeChild(), new FakeChild()]
    const calls = []
    const manager = new ConnectorProcessManager({
      registryPath: path,
      spawnImpl: (command, args) => {
        calls.push({ command, args })
        const child = children[calls.length - 1]
        if (child === undefined) throw new Error('unexpected spawn')
        return child
      },
      setTimeoutImpl: fn => { fn(); return { unref() {} } },
      clearTimeoutImpl: () => undefined,
      now: () => 100,
    })
    await manager.start('feishu-owner')
    children[0].emit('exit', 1, null)
    for (let index = 0; index < 100 && calls.length < 2; index += 1) {
      await new Promise(resolvePromise => setTimeout(resolvePromise, 5))
    }
    expect(calls).toHaveLength(2)
    expect(manager.status('feishu-owner')).toMatchObject({ running: true, restartPolicy: 'on-failure' })
    await manager.stop('feishu-owner')
    children[1].emit('exit', 1, null)
    await new Promise(resolvePromise => setImmediate(resolvePromise))
    expect(calls).toHaveLength(2)
  })

  it('rejects external connectors and insecure env files', async () => {
    const { path, envFile } = await registry()
    const manager = new ConnectorProcessManager({ registryPath: path })
    expect(() => resolveConnectorLaunch({ id: 'x', channel: 'feishu', processMode: 'external', envFile })).toThrow(/not companion-managed/)
    await chmod(envFile, 0o644)
    await expect(manager.start('feishu-owner')).rejects.toThrow(/0600 or 0400/)
  })
})
