import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error dependency-free companion ESM helper
import {
  assertManagedConnectorEnvPath,
  nextConnectorDefaults,
  readManagedConnectorEnv,
  readManagedFeishuConnectorEnv,
  serializeConnectorEnv,
  serializeFeishuConnectorEnv,
  writeManagedConnectorEnv,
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

  it('prefills channel-specific DingTalk ids, ports, capabilities and env paths', () => {
    const envRoot = '/home/test/.config/feishu4dsh'
    const defaults = nextConnectorDefaults([
      { id: 'feishu-owner', statusEndpoint: 'http://127.0.0.1:9090/status', envFile: `${envRoot}/20261203-feishu-owner.env` },
    ], { envRoot, now: new Date('2026-12-03T12:00:00'), channel: 'dingtalk' })
    expect(defaults).toMatchObject({
      connectorId: 'dingtalk-owner',
      label: '钉钉 Connector',
      channel: 'dingtalk',
      statusEndpoint: 'http://127.0.0.1:9190/status',
      envFile: `${envRoot}/20261203-dingtalk-owner.env`,
      capabilities: ['text.inbound', 'text.outbound', 'markdown.outbound'],
      processMode: 'companion-managed',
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
      taskStateDir: join(envRoot, 'feishu-owner-tasks'),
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
    expect(content).toContain('FEISHU4DSH_TASK_STATE_DIR=')
    expect(JSON.stringify(summary)).not.toContain('super-secret-value')
  })

  it('writes and reads a DingTalk connector env without exposing the client secret', async () => {
    const envRoot = await tempRoot()
    const path = join(envRoot, '20261203-dingtalk-owner.env')
    const content = serializeConnectorEnv({
      channel: 'dingtalk',
      connectorId: 'dingtalk-owner',
      instanceLabel: '钉钉主 Bot',
      healthPort: 9190,
      clientId: 'ding-client-id',
      clientSecret: 'ding-client-secret',
      robotCode: 'ding-robot',
      requireMention: false,
      allowedSenderIds: 'staff-1,staff-2',
      allowedConversationIds: 'cid-1',
      socketPath: '/run/user/1000/she/control.sock',
      tokenFile: '/home/test/.local/share/she/config/token',
      cursorFile: join(envRoot, 'dingtalk-owner-events.cursor'),
      taskStateDir: join(envRoot, 'dingtalk-owner-tasks'),
    })
    await writeManagedConnectorEnv(path, content, envRoot)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    const summary = await readManagedConnectorEnv(path, envRoot)
    expect(summary).toMatchObject({
      exists: true,
      permissionsOk: true,
      channel: 'dingtalk',
      connectorId: 'dingtalk-owner',
      healthPort: 9190,
      clientId: 'ding-client-id',
      clientIdConfigured: true,
      clientSecretConfigured: true,
      robotCodeConfigured: true,
      requireMention: false,
      allowedSenderIds: 'staff-1,staff-2',
      allowedConversationIds: 'cid-1',
      credentialsConfigured: true,
      sheControlSocketConfigured: true,
    })
    expect(JSON.stringify(summary)).not.toContain('ding-client-secret')
    expect(content).toContain('DINGTALK_SHE_CURSOR_FILE=')
    expect(content).toContain('DINGTALK4DSH_TASK_STATE_DIR=')
    expect(content).toContain('DINGTALK_HEALTH_PORT=9190')
  })

  it('rejects env writes outside the managed config directory', async () => {
    const root = await tempRoot()
    expect(() => assertManagedConnectorEnvPath(join(root, 'elsewhere.env'), join(root, 'feishu4dsh'))).toThrow(/directly under/)
    expect(() => assertManagedConnectorEnvPath('/tmp/connector.env', join(root, 'feishu4dsh'))).toThrow(/directly under/)
  })

  it('rejects symlinked env files instead of following them', async () => {
    const root = await tempRoot()
    const envRoot = join(root, 'feishu4dsh')
    await mkdir(envRoot, { recursive: true })
    const outside = join(root, 'outside.env')
    await writeFile(outside, 'FEISHU_APP_ID=cli_evil\nFEISHU_APP_SECRET=secret\n', { mode: 0o600 })
    const link = join(envRoot, 'linked.env')
    await symlink(outside, link)
    await expect(readManagedConnectorEnv(link, envRoot)).rejects.toThrow(/symlink/)
  })
})
