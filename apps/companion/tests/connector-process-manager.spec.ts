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

async function registry(statusEndpoint) {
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
      ...(statusEndpoint === undefined ? {} : { statusEndpoint }),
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


  it('auto-starts enabled companion-managed connectors and restarts only running ones', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-connector-autostart-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const envA = join(dir, 'feishu.env')
    const envB = join(dir, 'dingtalk.env')
    const envC = join(dir, 'disabled.env')
    const envD = join(dir, 'external.env')
    await writeFile(envA, 'APP_ID=a\n', { mode: 0o600 })
    await writeFile(envB, 'CLIENT_ID=b\n', { mode: 0o600 })
    await writeFile(envC, 'CLIENT_ID=c\n', { mode: 0o600 })
    await writeFile(envD, 'APP_ID=d\n', { mode: 0o600 })
    const registryPath = join(dir, 'connectors.json')
    await writeFile(registryPath, JSON.stringify({
      schema: 1,
      connectors: [
        { id: 'feishu-owner', channel: 'feishu', processMode: 'companion-managed', envFile: envA, capabilities: ['text.inbound'], enabled: true },
        { id: 'disabled-owner', channel: 'dingtalk', processMode: 'companion-managed', envFile: envC, capabilities: ['text.inbound'], enabled: false },
        { id: 'external-owner', channel: 'feishu', processMode: 'external', envFile: envD, capabilities: ['text.inbound'], enabled: true },
        { id: 'no-env', channel: 'feishu', processMode: 'companion-managed', capabilities: ['text.inbound'], enabled: true },
        { id: 'dingtalk-owner', channel: 'dingtalk', processMode: 'companion-managed', envFile: envB, capabilities: ['text.inbound'], enabled: true },
      ],
    }))
    const calls = []
    const manager = new ConnectorProcessManager({
      registryPath,
      spawnImpl: (command, args) => {
        calls.push({ command, args })
        return new FakeChild()
      },
      now: () => 100,
    })

    const started = await manager.startEnabled()
    expect(started.map(result => result.id)).toEqual(['feishu-owner', 'dingtalk-owner'])
    expect(started.every(result => result.ok)).toBe(true)
    expect(calls.map(call => call.command)).toEqual(['feishu4dsh-gateway', 'dingtalk4dsh-gateway'])
    expect(manager.status('feishu-owner').running).toBe(true)
    expect(manager.status('dingtalk-owner').running).toBe(true)
    expect(manager.status('disabled-owner').running).toBe(false)
    expect(manager.status('external-owner').running).toBe(false)

    await manager.stop('dingtalk-owner')
    const restarted = await manager.restartRunning()
    expect(restarted.map(result => result.id)).toEqual(['feishu-owner'])
    expect(restarted[0]).toMatchObject({ ok: true, status: { running: true } })
    expect(calls).toHaveLength(3)
    expect(manager.status('dingtalk-owner').running).toBe(false)
    await manager.stopAll()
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

  it('reclaims a stale same-connector process holding the status port', async () => {
    const endpoint = 'http://127.0.0.1:9190/status'
    const { path } = await registry(endpoint)
    const child = new FakeChild()
    const signals = []
    let portChecks = 0
    const manager = new ConnectorProcessManager({
      registryPath: path,
      spawnImpl: () => child,
      probeStatus: async () => ({
        connectorInfo: { id: 'feishu-owner' },
        process: { pid: 4321 },
      }),
      portAvailable: async () => {
        portChecks += 1
        return portChecks > 1
      },
      killImpl: (pid, signal) => { signals.push({ pid, signal }) },
      now: () => Date.now(),
    })
    await expect(manager.start('feishu-owner')).resolves.toMatchObject({ running: true, pid: 1234 })
    expect(signals).toEqual([{ pid: 4321, signal: 'SIGTERM' }])
    await manager.stop('feishu-owner')
  })

  it('fails closed without spawning when the status port is owned by another connector', async () => {
    const endpoint = 'http://127.0.0.1:9190/status'
    const { path } = await registry(endpoint)
    let spawns = 0
    const manager = new ConnectorProcessManager({
      registryPath: path,
      spawnImpl: () => { spawns += 1; return new FakeChild() },
      probeStatus: async () => ({
        connectorInfo: { id: 'dingtalk-other' },
        process: { pid: 9876 },
      }),
      portAvailable: async () => false,
    })
    await expect(manager.start('feishu-owner')).rejects.toThrow(/status port 9190 is already in use by connector "dingtalk-other"/)
    expect(spawns).toBe(0)
    expect(manager.status('feishu-owner').lastError).toContain('status port 9190')
  })

  it('does not enter a tight restart loop when a permanent port conflict remains', async () => {
    const endpoint = 'http://127.0.0.1:9190/status'
    const { path } = await registry(endpoint)
    const children = [new FakeChild()]
    let spawns = 0
    let conflict = false
    const manager = new ConnectorProcessManager({
      registryPath: path,
      spawnImpl: () => {
        spawns += 1
        const child = children[spawns - 1]
        if (child === undefined) throw new Error('unexpected spawn')
        return child
      },
      probeStatus: async () => conflict
        ? { connectorInfo: { id: 'dingtalk-other' }, process: { pid: 9876 } }
        : undefined,
      portAvailable: async () => !conflict,
      setTimeoutImpl: fn => { fn(); return { unref() {} } },
      clearTimeoutImpl: () => undefined,
    })
    await manager.start('feishu-owner')
    conflict = true
    children[0].emit('exit', 1, null)
    for (let index = 0; index < 100 && !(manager.status('feishu-owner').lastError ?? '').includes('status port 9190'); index += 1) {
      await new Promise(resolvePromise => setTimeout(resolvePromise, 5))
    }
    expect(spawns).toBe(1)
    expect(manager.status('feishu-owner').running).toBe(false)
    expect(manager.status('feishu-owner').lastError).toContain('status port 9190')
  })


  it('resolves and launches companion-managed dws connectors through the env-file launcher shim', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-dws-process-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const envFile = join(dir, '20261231-dws-owner.env')
    await writeFile(envFile, 'DWS_CLIENT_ID=id\n', { mode: 0o600 })
    await chmod(envFile, 0o600)
    const fakeDws = join(dir, 'dws')
    await writeFile(fakeDws, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    await chmod(fakeDws, 0o755)
    const registryPath = join(dir, 'connectors.json')
    await writeFile(registryPath, JSON.stringify({
      schema: 1,
      connectors: [{
        id: 'dws-owner', channel: 'dws', label: 'dws', processMode: 'companion-managed',
        envFile, command: fakeDws, restartPolicy: 'on-failure', restartDelayMs: 1_000,
        capabilities: ['text.inbound'], enabled: true,
      }],
    }))
    const launch = resolveConnectorLaunch({
      id: 'dws-owner', channel: 'dws', processMode: 'companion-managed', envFile, command: fakeDws,
    }, { env: { PATH: '' }, home: dir, bridgeScript: '/opt/she/scripts/dws-she-bridge.mjs' })
    expect(launch).toMatchObject({
      command: fakeDws,
      mode: 'dws',
      envFile,
      args: [
        'dev', 'connect', '--channel', 'custom',
        '--agent-cmd', 'node /opt/she/scripts/dws-she-bridge.mjs',
        '--agent-memory=false', '--daemon', '--alwayson',
      ],
    })
    expect(launch.launcher).toMatchObject({
      command: process.execPath,
      args: [
        expect.stringContaining('dws-connector-launcher.mjs'),
        '--dws', fakeDws,
        '--env-file', envFile,
        '--',
        'dev', 'connect', '--channel', 'custom',
        '--agent-cmd', 'node /opt/she/scripts/dws-she-bridge.mjs',
        '--agent-memory=false', '--daemon', '--alwayson',
      ],
    })

    const children = [new FakeChild(), new FakeChild()]
    const calls = []
    const manager = new ConnectorProcessManager({
      registryPath,
      env: { PATH: '' },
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
    await expect(manager.start('dws-owner')).resolves.toMatchObject({ id: 'dws-owner', running: true, pid: 1234 })
    expect(calls[0]).toMatchObject({
      command: process.execPath,
      args: expect.arrayContaining(['--dws', fakeDws, '--env-file', envFile, '--', 'dev', 'connect']),
    })
    children[0].emit('exit', 1, null)
    for (let index = 0; index < 100 && calls.length < 2; index += 1) {
      await new Promise(resolvePromise => setTimeout(resolvePromise, 5))
    }
    expect(calls).toHaveLength(2)
    expect(manager.status('dws-owner')).toMatchObject({ running: true, restartPolicy: 'on-failure' })
    await manager.stop('dws-owner')
  })

  it('reports a clear error when no dws launcher can be resolved', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-dws-missing-'))
    cleanup.push(async () => rm(dir, { recursive: true, force: true }))
    const envFile = join(dir, 'dws.env')
    await writeFile(envFile, 'DWS_CLIENT_ID=id\n', { mode: 0o600 })
    await chmod(envFile, 0o600)
    expect(() => resolveConnectorLaunch({
      id: 'dws-owner', channel: 'dws', processMode: 'companion-managed', envFile,
    }, { env: { PATH: '' }, home: join(dir, 'empty-home') })).toThrow(/dws CLI was not found/)
  })

  it('rejects external connectors and insecure env files', async () => {
    const { path, envFile } = await registry()
    const manager = new ConnectorProcessManager({ registryPath: path })
    expect(() => resolveConnectorLaunch({ id: 'x', channel: 'feishu', processMode: 'external', envFile })).toThrow(/not companion-managed/)
    await chmod(envFile, 0o644)
    await expect(manager.start('feishu-owner')).rejects.toThrow(/0600 or 0400/)
  })
})
