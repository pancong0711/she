import { describe, expect, it } from 'vitest'
import { connectorEnvFile, nextConnectorEndpoint, normalizeConnectorDrafts } from '../src/connector-setup.js'

describe('connector setup defaults', () => {
  it('allocates channel-specific DingTalk defaults when ids and endpoints are empty', () => {
    const normalized = normalizeConnectorDrafts([
      { id: '', channel: 'dingtalk', statusEndpoint: '', envFile: '' },
    ], {
      envRoot: '/home/test/.config/feishu4dsh',
      date: new Date('2026-12-03T12:00:00'),
    })
    expect(normalized[0]).toMatchObject({
      id: 'dingtalk-owner',
      statusEndpoint: 'http://127.0.0.1:9190/status',
      envFile: '/home/test/.config/feishu4dsh/20261203-dingtalk-owner.env',
    })
  })


  it('allocates dws ids/env files while leaving the optional status endpoint empty', () => {
    const normalized = normalizeConnectorDrafts([
      { id: '', channel: 'dws', statusEndpoint: '', envFile: '' },
    ], {
      envRoot: '/home/test/.config/feishu4dsh',
      date: new Date('2026-12-03T12:00:00'),
    })
    expect(normalized[0]).toMatchObject({
      id: 'dws-owner',
      statusEndpoint: '',
      envFile: '/home/test/.config/feishu4dsh/20261203-dws-owner.env',
    })
    const second = normalizeConnectorDrafts([
      normalized[0]!,
      { id: 'dws-owner', channel: 'dws', statusEndpoint: '', envFile: '' },
    ], {
      envRoot: '/home/test/.config/feishu4dsh',
      date: new Date('2026-12-03T12:00:00'),
    })
    expect(second[1]).toMatchObject({
      id: 'dws-owner-2',
      statusEndpoint: '',
      envFile: '/home/test/.config/feishu4dsh/20261203-dws-owner-2.env',
    })
  })

  it('allocates the next free port and a date-prefixed env file', () => {
    const rows = [
      { id: 'feishu-owner', statusEndpoint: 'http://127.0.0.1:9090/status', envFile: '/home/test/.config/feishu4dsh/20261203-feishu-owner.env' },
      { id: 'feishu-owner', statusEndpoint: 'http://127.0.0.1:9090/status', envFile: '' },
    ]
    const normalized = normalizeConnectorDrafts(rows, {
      envRoot: '/home/test/.config/feishu4dsh',
      date: new Date('2026-12-03T12:00:00'),
    })
    expect(normalized[1]).toMatchObject({
      id: 'feishu-owner-2',
      statusEndpoint: 'http://127.0.0.1:9091/status',
      envFile: '/home/test/.config/feishu4dsh/20261203-feishu-owner-2.env',
    })
    expect(nextConnectorEndpoint([{ statusEndpoint: 'http://127.0.0.1:9090/status' }])).toBe('http://127.0.0.1:9091/status')
    expect(connectorEnvFile('/tmp/env', 'feishu-owner', new Date('2026-12-03T12:00:00'))).toBe('/tmp/env/20261203-feishu-owner.env')
    const repaired = normalizeConnectorDrafts([{ id: 'feishu-owner', statusEndpoint: 'http://127.0.0.1:9090/status', envFile: '/home/user/.config/user-feiishu-connector' }], { envRoot: '/home/test/.config/feishu4dsh', date: new Date('2026-12-03T12:00:00') })
    expect(repaired[0]?.envFile).toBe('/home/test/.config/feishu4dsh/20261203-feishu-owner.env')
  })
})
