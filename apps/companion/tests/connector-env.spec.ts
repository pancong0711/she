import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error dependency-free companion ESM helper
import {
  assertManagedConnectorEnvPath,
  nextConnectorDefaults,
  readManagedFeishuConnectorEnv,
  serializeFeishuConnectorEnv,
  writeManagedFeishuConnectorEnv,
} from '../connector-env.mjs'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

async function tempRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'she-connector-env-'))
  cleanup.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

describe('PWA-managed connector env', () => {
  it('prefills unique ids, status ports and date-prefixed env paths', () => {
    const envRoot = '/home/test/.config/feishu4dsh'
    const defaults = nextConnectorDefaults([
      { id: 'feishu-owner', statusEndpoint: 'http://127.0.0.1:9090/status', envFile: `${envRoot}/20261203-feishu-owner.env` },
    ], { envRoot, now: new Date('2026-12-03T12:00:00') })
    expect(defaults).toMatchObject({
      connectorId: 'feishu-owner-2',
      statusEndpoint: 'http://127.0.0.1:9091/status',
      envFile: `${envRoot}/20261203-feishu-owner-2.env`,
      processMode: 'companion-managed',
      restartPolicy: 'on-failure',
    })
  })

  it('writes a 0600 env file and returns only redacted configuration state', async () => {
    const envRoot = await tempRoot()
    const path = join(envRoot, '20261203-feishu-owner.env')
    const content = serializeFeishuConnectorEnv({
      connectorId: 'feishu-owner',
      healthPort: 9090,
      appId: 'cli_test',
      appSecret: 'super-secret-value',
      domain: 'feishu',
      requireMention: true,
      allowedOpenIds: ['ou_test'],
      allowedChatIds: [],
      socketPath: '/run/user/1000/she/control.sock',
      tokenFile: '/home/test/.local/share/she/config/token',
      cursorFile: join(envRoot, 'feishu-owner-events.cursor'),
    })
    await writeManagedFeishuConnectorEnv(path, content, envRoot)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    const summary = await readManagedFeishuConnectorEnv(path, envRoot)
    expect(summary).toMatchObject({
      exists: true,
      permissionsOk: true,
      connectorId: 'feishu-owner',
      healthPort: 9090,
      appId: 'cli_test',
      appIdConfigured: true,
      appSecretConfigured: true,
      allowedOpenIds: 'ou_test',
      sheControlSocketConfigured: true,
    })
    expect(JSON.stringify(summary)).not.toContain('super-secret-value')
  })

  it('rejects env writes outside the managed config directory', async () => {
    const root = await tempRoot()
    expect(() => assertManagedConnectorEnvPath(join(root, 'elsewhere.env'), join(root, 'feishu4dsh'))).toThrow(/directly under/)
    expect(() => assertManagedConnectorEnvPath('/tmp/connector.env', join(root, 'feishu4dsh'))).toThrow(/directly under/)
  })
})
