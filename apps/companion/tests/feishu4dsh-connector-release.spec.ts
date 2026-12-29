import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free companion ESM helper
import {
  DEFAULT_FEISHU4DSH_CONNECTOR_VERSION,
  FEISHU4DSH_CONNECTOR_RELEASES,
  LATEST_FEISHU4DSH_CONNECTOR_VERSION,
  SHE_CONNECTOR_CLIENT_VERSION,
  SHE_CONNECTOR_PROTOCOL_VERSION,
  connectorInstallMatchesRelease,
  connectorPackageMismatch,
  connectorVersionFromReleaseTag,
  evaluateFeishu4dshLatestRelease,
  npmGlobalPackageJsonCandidates,
  npmResolvedPackageJsonCandidates,
  resolveFeishu4dshConnectorRelease,
  verifyFeishu4dshConnectorAsset,
} from '../feishu4dsh-connector-release.mjs'

describe('feishu4dsh standalone connector releases', () => {
  it('pins the connector and its SHE client packages to immutable release assets', () => {
    const release = resolveFeishu4dshConnectorRelease(DEFAULT_FEISHU4DSH_CONNECTOR_VERSION)
    expect(release).toMatchObject({
      version: '0.31.2',
      tag: 'connector-v0.31.2',
      sheClientVersion: '0.1.6',
      sheProtocolVersion: '0.1.4',
      npmDependencies: [{ name: 'dingtalk-stream', version: '2.1.6-beta.1' }],
    })
    expect(release.assets.map(asset => asset.packageName)).toEqual([
      'feishu4dsh',
      '@she/client',
      '@she/protocol',
    ])
    for (const asset of release.assets) {
      expect(asset.url).toMatch(/^https:\/\/pancong0711\.github\.io\/she\/connectors\/0\.31\.2\//)
      expect(asset.fallbackUrl).toMatch(/^https:\/\/github\.com\/pancong0711\/(?:feishu4dsh|she)\/releases\/download\//)
      expect(asset.fileName).toMatch(/^[A-Za-z0-9@._-]+\.tgz$/)
      expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/)
    }
    expect(FEISHU4DSH_CONNECTOR_RELEASES['0.31.2']).toBe(release)
    expect(release.assets.find(asset => asset.id === 'connector')?.sha256).toBe('0e109441471c53678a3e16bc1554c3b52cafd938cda8693e9ae3ef780465939a')
    expect(release.assets.find(asset => asset.id === 'she-client')?.sha256).toBe('ece643b6367fb1ed06f02cc218854ff1ef4e5b54eedd5a6aaeb56c4720e51cec')
    expect(release.assets.find(asset => asset.id === 'she-protocol')?.sha256).toBe('6456df3b787dca58f83e7aaec8d03913ea7944615cfcee4dcde72fe87bcd6f40')
    const previous = resolveFeishu4dshConnectorRelease('0.31.1')
    expect(previous).toMatchObject({ version: '0.31.1', tag: 'connector-v0.31.1' })
    expect(previous.assets.find(asset => asset.id === 'connector')?.sha256).toBe('19ff159ce3425f26ee9a1766ff0e9823fbbd38d16c9bb3b14d5f8e02bcc293ca')
  })

  it('binds every pinned connector release to its own immutable SHE package versions', () => {
    for (const [version, release] of Object.entries(FEISHU4DSH_CONNECTOR_RELEASES)) {
      expect(release.version).toBe(version)
      const client = release.assets.find(asset => asset.id === 'she-client')
      const protocol = release.assets.find(asset => asset.id === 'she-protocol')
      expect(client?.fileName).toBe(`she-client-${release.sheClientVersion}.tgz`)
      expect(protocol?.fileName).toBe(`she-protocol-${release.sheProtocolVersion}.tgz`)
    }
    expect(FEISHU4DSH_CONNECTOR_RELEASES['0.31.2']).toMatchObject({
      sheClientVersion: '0.1.6',
      sheProtocolVersion: '0.1.4',
    })
    expect(FEISHU4DSH_CONNECTOR_RELEASES['0.31.1']).toMatchObject({
      sheClientVersion: '0.1.6',
      sheProtocolVersion: '0.1.4',
    })
    expect(FEISHU4DSH_CONNECTOR_RELEASES['0.30.2']).toMatchObject({
      sheClientVersion: '0.1.6',
      sheProtocolVersion: '0.1.4',
    })
    expect(FEISHU4DSH_CONNECTOR_RELEASES['0.30.1']).toMatchObject({
      sheClientVersion: '0.1.6',
      sheProtocolVersion: '0.1.4',
    })
    expect(FEISHU4DSH_CONNECTOR_RELEASES['0.30.0']).toMatchObject({
      sheClientVersion: '0.1.5',
      sheProtocolVersion: '0.1.3',
    })
    expect(FEISHU4DSH_CONNECTOR_RELEASES['0.27.3']).toMatchObject({
      sheClientVersion: '0.1.4',
      sheProtocolVersion: '0.1.3',
    })
    expect(SHE_CONNECTOR_CLIENT_VERSION).toBe('0.1.6')
    expect(SHE_CONNECTOR_PROTOCOL_VERSION).toBe('0.1.4')
  })

  it('validates installed package versions against the requested release, not the latest pin', () => {
    const latest = resolveFeishu4dshConnectorRelease('0.31.2')
    const previous = resolveFeishu4dshConnectorRelease('0.31.1')
    const installedLatest = {
      installed: true,
      version: '0.31.2',
      dingtalkVersion: '0.31.2',
      sheClientVersion: '0.1.6',
      sheProtocolVersion: '0.1.4',
    }
    const installedPrevious = {
      installed: true,
      version: '0.31.1',
      dingtalkVersion: '0.31.1',
      sheClientVersion: '0.1.6',
      sheProtocolVersion: '0.1.4',
    }
    expect(connectorInstallMatchesRelease(latest, installedLatest)).toBe(true)
    expect(connectorInstallMatchesRelease(previous, installedPrevious)).toBe(true)
    expect(connectorInstallMatchesRelease(latest, installedPrevious)).toBe(false)
    expect(connectorInstallMatchesRelease(previous, installedLatest)).toBe(false)
    expect(connectorPackageMismatch(previous, installedPrevious)).toBeUndefined()
    expect(connectorPackageMismatch(latest, installedLatest)).toBeUndefined()
    expect(connectorPackageMismatch(latest, { ...installedLatest, sheClientVersion: '0.1.5' }))
      .toContain('@she/client 0.1.5, expected 0.1.6')
    expect(connectorPackageMismatch(latest, { ...installedLatest, sheProtocolVersion: '0.1.3' }))
      .toContain('@she/protocol 0.1.3, expected 0.1.4')
  })

  it('rejects unknown or unsafe versions instead of turning them into npm specs', () => {
    expect(() => resolveFeishu4dshConnectorRelease('0.27.2')).toThrow(/not a pinned/)
    expect(() => resolveFeishu4dshConnectorRelease('--registry=https://evil.invalid')).toThrow(/invalid/)
    expect(() => resolveFeishu4dshConnectorRelease('')).toThrow(/invalid/)
  })

  it('verifies archive bytes against the pinned SHA-256', () => {
    const bytes = Buffer.from('release archive bytes')
    const asset = {
      packageName: 'feishu4dsh',
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }
    expect(verifyFeishu4dshConnectorAsset(bytes, asset)).toBe(asset.sha256)
    expect(() => verifyFeishu4dshConnectorAsset(Buffer.from('tampered'), asset)).toThrow(/SHA-256 mismatch/)
  })

  it('checks a connector-local @she/client before the hoisted copy', () => {
    expect(npmResolvedPackageJsonCandidates('/home/me/.she/tools/feishu4dsh/0.26.0', 'feishu4dsh', '@she/client')).toEqual([
      '/home/me/.she/tools/feishu4dsh/0.26.0/lib/node_modules/feishu4dsh/node_modules/@she/client/package.json',
      '/home/me/.she/tools/feishu4dsh/0.26.0/lib/node_modules/@she/client/package.json',
      '/home/me/.she/tools/feishu4dsh/0.26.0/node_modules/feishu4dsh/node_modules/@she/client/package.json',
      '/home/me/.she/tools/feishu4dsh/0.26.0/node_modules/@she/client/package.json',
    ])
    expect(npmResolvedPackageJsonCandidates('', 'feishu4dsh', '@she/client')).toEqual([])
  })

  it('finds @she/client package metadata in POSIX and Windows npm global layouts', () => {
    expect(npmGlobalPackageJsonCandidates('/home/me/.she/tools/feishu4dsh/0.26.0', '@she/client')).toEqual([
      '/home/me/.she/tools/feishu4dsh/0.26.0/lib/node_modules/@she/client/package.json',
      '/home/me/.she/tools/feishu4dsh/0.26.0/node_modules/@she/client/package.json',
    ])
    expect(npmGlobalPackageJsonCandidates('', '@she/client')).toEqual([])
    expect(npmGlobalPackageJsonCandidates('/tmp/prefix', '')).toEqual([])
  })

  it('treats latest as the latest SHE-verified connector release', () => {
    expect(LATEST_FEISHU4DSH_CONNECTOR_VERSION).toBe('0.31.2')
    expect(resolveFeishu4dshConnectorRelease('latest')).toBe(FEISHU4DSH_CONNECTOR_RELEASES[LATEST_FEISHU4DSH_CONNECTOR_VERSION])
  })

  it('reads the connector version from the release tag', () => {
    expect(connectorVersionFromReleaseTag('connector-v0.24.2')).toBe('0.24.2')
    expect(connectorVersionFromReleaseTag('v0.24.2')).toBeUndefined()
    expect(connectorVersionFromReleaseTag('connector-v--bad')).toBeUndefined()
  })

  it('reports upstream latest and only marks pinned versions as installable', () => {
    const latest = evaluateFeishu4dshLatestRelease({
      tag_name: 'connector-v0.31.2',
      html_url: 'https://github.com/pancong0711/feishu4dsh/releases/tag/connector-v0.31.2',
      published_at: '2026-12-29T12:06:06Z',
      assets: [
        { name: 'feishu4dsh-0.31.2.tgz', size: 790051 },
        { name: 'SHA256SUMS-feishu4dsh-0.31.2.txt', size: 88 },
      ],
    })
    expect(latest).toMatchObject({
      status: 'up_to_date',
      upstreamVersion: '0.31.2',
      verifiedVersion: '0.31.2',
      installable: true,
      updateAvailable: false,
      checksumAvailable: true,
    })
    const unverified = evaluateFeishu4dshLatestRelease({
      tag_name: 'connector-v0.31.3',
      html_url: 'https://example.invalid/release',
      assets: [{ name: 'feishu4dsh-0.31.3.tgz', size: 1 }],
    })
    expect(unverified).toMatchObject({
      status: 'newer_unverified',
      upstreamVersion: '0.31.3',
      verifiedVersion: '0.31.2',
      installable: false,
      updateAvailable: true,
      checksumAvailable: false,
    })
  })
})
