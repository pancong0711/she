import { describe, expect, it } from 'vitest'
import { connectorInstallNeedsUpdate, connectorInstallStatusLabel } from '../src/connector-install.js'

describe('connector install status', () => {
  it('requires an update when either installed gateway is older than the verified target', () => {
    expect(connectorInstallNeedsUpdate({ installed: true, feishuVersion: '0.24.2', dingtalkVersion: '0.24.2' }, '0.26.0')).toBe(true)
    expect(connectorInstallNeedsUpdate({ installed: true, feishuVersion: '0.26.0', dingtalkVersion: '0.24.2' }, '0.26.0')).toBe(true)
    expect(connectorInstallNeedsUpdate({ installed: false }, '0.26.0')).toBe(true)
    expect(connectorInstallNeedsUpdate({ installed: true, feishuVersion: '0.26.0', dingtalkVersion: '0.26.0' }, '0.26.0')).toBe(false)
  })

  it('requires a reinstall when the connector resolves an older @she/client', () => {
    expect(connectorInstallNeedsUpdate({
      installed: true,
      feishuVersion: '0.26.0',
      dingtalkVersion: '0.26.0',
      sheClientVersion: '0.1.2',
      sheClientTargetVersion: '0.1.3',
    }, '0.26.0')).toBe(true)
    expect(connectorInstallNeedsUpdate({
      installed: true,
      feishuVersion: '0.26.0',
      dingtalkVersion: '0.26.0',
      sheClientVersion: '0.1.3',
      sheClientTargetVersion: '0.1.3',
    }, '0.26.0')).toBe(false)
  })

  it('requires a reinstall when the connector resolves an older @she/protocol', () => {
    expect(connectorInstallNeedsUpdate({
      installed: true,
      feishuVersion: '0.27.3',
      dingtalkVersion: '0.27.3',
      sheClientVersion: '0.1.4',
      sheClientTargetVersion: '0.1.4',
      sheProtocolVersion: '0.1.2',
      sheProtocolTargetVersion: '0.1.3',
    }, '0.27.3')).toBe(true)
    expect(connectorInstallNeedsUpdate({
      installed: true,
      feishuVersion: '0.27.3',
      dingtalkVersion: '0.27.3',
      sheClientVersion: '0.1.4',
      sheClientTargetVersion: '0.1.4',
      sheProtocolVersion: '0.1.3',
      sheProtocolTargetVersion: '0.1.3',
    }, '0.27.3')).toBe(false)
  })

  it('does not call an old installed version up to date just because upstream matches SHE verification', () => {
    expect(connectorInstallStatusLabel({
      state: { installed: true, feishuVersion: '0.24.2', dingtalkVersion: '0.24.2' },
      targetVersion: '0.26.0',
      upstreamVersion: '0.26.0',
      upstreamStatus: 'up_to_date',
    })).toBe('有新版本可更新到 0.26.0')
  })

  it('shows a client mismatch as a reinstall requirement, not up to date', () => {
    expect(connectorInstallStatusLabel({
      state: {
        installed: true,
        feishuVersion: '0.26.0',
        dingtalkVersion: '0.26.0',
        sheClientVersion: '0.1.2',
        sheClientTargetVersion: '0.1.3',
      },
      targetVersion: '0.26.0',
      upstreamVersion: '0.26.0',
      upstreamStatus: 'up_to_date',
    })).toBe('@she/client 0.1.2 / 目标 0.1.3，需要重新安装')
  })

  it('distinguishes an unverified upstream release from the installable verified target', () => {
    expect(connectorInstallStatusLabel({
      state: { installed: true, feishuVersion: '0.26.0', dingtalkVersion: '0.26.0' },
      targetVersion: '0.26.0',
      upstreamVersion: '0.27.0',
      upstreamStatus: 'newer_unverified',
    })).toBe('已是最新已验证版本；上游 0.27.0 尚未验证')
  })
})
