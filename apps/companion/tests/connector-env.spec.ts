import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
// @ts-expect-error dependency-free companion ESM helper
import {
  assertManagedConnectorEnvPath,
  nextConnectorDefaults,
  parseConnectorEnvText,
  readManagedConnectorEnv,
  readManagedFeishuConnectorEnv,
  serializeConnectorEnv,
  serializeFeishuConnectorEnv,
  upsertConnectorEnvValue,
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

  it('parses and upserts one connector env assignment without touching secrets', () => {
    const content = [
      '# generated',
      'export SHE_TOKEN_FILE="/old-token-file"',
      'FEISHU_APP_SECRET=super-secret-value',
      'SHE_TOKEN_FILE=/second-token-file',
      '',
    ].join('\n')
    expect(parseConnectorEnvText(content)).toMatchObject({
      SHE_TOKEN_FILE: '/second-token-file',
      FEISHU_APP_SECRET: 'super-secret-value',
    })
    const next = upsertConnectorEnvValue(content, 'SHE_TOKEN_FILE', '/scoped/token')
    expect(next).toContain('SHE_TOKEN_FILE=/scoped/token\n')
    expect(next).not.toContain('/old-token-file')
    expect(next).not.toContain('/second-token-file')
    expect(next).toContain('FEISHU_APP_SECRET=super-secret-value')
    expect(upsertConnectorEnvValue('FEISHU_APP_ID=cli_x', 'SHE_TOKEN_FILE', '/scoped/token'))
      .toBe('FEISHU_APP_ID=cli_x\nSHE_TOKEN_FILE=/scoped/token\n')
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
      progressMode: 'compact',
      workerTaskDisplay: 'visible',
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
      progressMode: 'compact',
      workerTaskDisplay: 'visible',
      sheControlSocketConfigured: true,
    })
    expect(content).toContain('FEISHU4DSH_TASK_STATE_DIR=')
    expect(content).toContain('FEISHU4DSH_PROGRESS_MODE=compact')
    expect(content).toContain('FEISHU4DSH_WORKER_TASK_DISPLAY=visible')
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
      progressMode: 'compact',
      workerTaskDisplay: 'visible',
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
      progressMode: 'compact',
      workerTaskDisplay: 'visible',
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
    expect(content).toContain('DINGTALK4DSH_PROGRESS_MODE=compact')
    expect(content).toContain('DINGTALK4DSH_WORKER_TASK_DISPLAY=visible')
  })

  it('defaults progress and worker display modes and rejects invalid values at generation time', () => {
    const dingtalk = {
      channel: 'dingtalk',
      connectorId: 'dingtalk-owner',
      healthPort: 9190,
      clientId: 'ding-client-id',
      clientSecret: 'ding-client-secret',
    }
    const feishu = {
      channel: 'feishu',
      connectorId: 'feishu-owner',
      healthPort: 9090,
      appId: 'cli_test',
      appSecret: 'app-secret',
    }
    const dingtalkContent = serializeConnectorEnv(dingtalk)
    expect(dingtalkContent).toContain('DINGTALK4DSH_PROGRESS_MODE=collapse')
    expect(dingtalkContent).toContain('DINGTALK4DSH_WORKER_TASK_DISPLAY=summary-only')
    expect(serializeConnectorEnv({ ...dingtalk, progressMode: 'verbose' })).toContain('DINGTALK4DSH_PROGRESS_MODE=verbose')
    expect(serializeConnectorEnv({ ...dingtalk, workerTaskDisplay: 'visible' })).toContain('DINGTALK4DSH_WORKER_TASK_DISPLAY=visible')
    expect(() => serializeConnectorEnv({ ...dingtalk, progressMode: 'streaming' })).toThrow(/collapse, compact or verbose/)
    expect(() => serializeConnectorEnv({ ...dingtalk, workerTaskDisplay: 'all' })).toThrow(/summary-only or visible/)

    const feishuContent = serializeConnectorEnv(feishu)
    expect(feishuContent).toContain('FEISHU4DSH_PROGRESS_MODE=collapse')
    expect(feishuContent).toContain('FEISHU4DSH_WORKER_TASK_DISPLAY=summary-only')
    expect(() => serializeConnectorEnv({ ...feishu, progressMode: 'streaming' })).toThrow(/collapse, compact or verbose/)
    expect(() => serializeConnectorEnv({ ...feishu, workerTaskDisplay: 'all' })).toThrow(/summary-only or visible/)
  })


  it('prefills dws defaults and writes a 0600 dws env without exposing the secret', async () => {
    const envRoot = '/home/test/.config/feishu4dsh'
    const defaults = nextConnectorDefaults([], { envRoot, now: new Date('2026-12-03T12:00:00'), channel: 'dws' })
    expect(defaults).toMatchObject({
      connectorId: 'dws-owner',
      channel: 'dws',
      label: '钉钉 (dws) Connector',
      envFile: `${envRoot}/20261203-dws-owner.env`,
      processMode: 'companion-managed',
      restartPolicy: 'on-failure',
    })
    expect(defaults.statusEndpoint).toBeUndefined()

    const root = await tempRoot()
    const dir = join(root, 'feishu4dsh')
    const path = join(dir, '20261203-dws-owner.env')
    const content = serializeConnectorEnv({
      channel: 'dws',
      connectorId: 'dws-owner',
      clientId: 'dws-client-id',
      clientSecret: 'dws-client-secret',
      allowedUsers: 'staff-1, staff-2',
      allowedGroups: 'group-1\ngroup-2',
      socketPath: '/run/user/1000/she/control.sock',
      tokenFile: '/home/test/.config/she/connector-tokens/dws-owner.token',
      actorId: 'staff-owner',
      conversationKey: 'dws:custom-key',
      compactTimeoutMs: 300000,
    })
    expect(content).toContain('DWS_CLIENT_ID=dws-client-id')
    expect(content).toContain('DWS_CLIENT_SECRET=dws-client-secret')
    expect(content).toContain('DWS_ALLOWED_USERS=staff-1,staff-2')
    expect(content).toContain('DWS_ALLOWED_GROUPS=group-1,group-2')
    expect(content).toContain('SHE_DWS_CONNECTOR_ID=dws-owner')
    expect(content).toContain('SHE_DWS_ACTOR_ID=staff-owner')
    expect(content).toContain('SHE_DWS_CONVERSATION_KEY=dws:custom-key')
    expect(content).toContain('SHE_DWS_COMPACT_TIMEOUT_MS=300000')
    expect(content).toContain('SHE_CONTROL_SOCKET=/run/user/1000/she/control.sock')
    expect(content).toContain('SHE_CONNECTOR_TOKEN_FILE=/home/test/.config/she/connector-tokens/dws-owner.token')
    expect(content).not.toContain('SHE_TOKEN_FILE=')
    await writeManagedConnectorEnv(path, content, dir)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    const summary = await readManagedConnectorEnv(path, dir)
    expect(summary).toMatchObject({
      exists: true,
      permissionsOk: true,
      channel: 'dws',
      connectorId: 'dws-owner',
      clientId: 'dws-client-id',
      clientIdConfigured: true,
      clientSecretConfigured: true,
      unifiedAppIdConfigured: false,
      allowedUsers: 'staff-1,staff-2',
      allowedGroups: 'group-1,group-2',
      actorId: 'staff-owner',
      conversationKey: 'dws:custom-key',
      compactTimeoutMs: 300000,
      sheControlSocketConfigured: true,
      sheTokenFileConfigured: true,
      credentialsConfigured: true,
    })
    expect(JSON.stringify(summary)).not.toContain('dws-client-secret')
  })

  it('supports unified app id dws envs, applies safe defaults, and validates inputs', async () => {
    const root = await tempRoot()
    const dir = join(root, 'feishu4dsh')
    const path = join(dir, '20261203-dws-unified.env')
    const content = serializeConnectorEnv({
      channel: 'dws',
      connectorId: 'dws-unified',
      unifiedAppId: 'unified-app-1',
      allowedUsers: [],
      allowedGroups: [],
      tokenFile: '/tmp/dws-unified.token',
    })
    expect(content).toContain('DWS_UNIFIED_APP_ID=unified-app-1')
    expect(content).not.toContain('DWS_CLIENT_SECRET=')
    expect(content).toContain('SHE_DWS_ACTOR_ID=dws-unified')
    expect(content).toContain('SHE_DWS_CONVERSATION_KEY=dws:dws-unified')
    await writeManagedConnectorEnv(path, content, dir)
    const summary = await readManagedConnectorEnv(path, dir)
    expect(summary).toMatchObject({
      channel: 'dws',
      unifiedAppId: 'unified-app-1',
      unifiedAppIdConfigured: true,
      clientSecretConfigured: false,
      credentialsConfigured: true,
    })
    expect(() => serializeConnectorEnv({ channel: 'dws', connectorId: 'x' })).toThrow(/DWS_CLIENT_ID/)
    expect(() => serializeConnectorEnv({ channel: 'dws', connectorId: 'x', clientId: 'id' })).toThrow(/DWS_CLIENT_SECRET/)
    expect(() => serializeConnectorEnv({ channel: 'dws', connectorId: 'x', unifiedAppId: 'app', compactTimeoutMs: 5 })).toThrow(/SHE_DWS_COMPACT_TIMEOUT_MS/)
    expect(() => serializeConnectorEnv({ channel: 'dws', connectorId: 'x', unifiedAppId: 'app', allowedUsers: 'a\u0000b' })).toThrow(/control characters/)
  })

  it('reads legacy env files without progress settings using the safe defaults', async () => {
    const envRoot = await tempRoot()
    const path = join(envRoot, '20261203-feishu-owner.env')
    await writeFile(path, 'FEISHU_APP_ID=cli_test\nFEISHU_APP_SECRET=secret\n', { mode: 0o600 })
    const summary = await readManagedConnectorEnv(path, envRoot)
    expect(summary).toMatchObject({ progressMode: 'collapse', workerTaskDisplay: 'summary-only' })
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
