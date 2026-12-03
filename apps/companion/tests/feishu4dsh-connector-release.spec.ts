import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free companion ESM helper
import {
  DEFAULT_FEISHU4DSH_CONNECTOR_VERSION,
  FEISHU4DSH_CONNECTOR_RELEASES,
  LATEST_FEISHU4DSH_CONNECTOR_VERSION,
  connectorVersionFromReleaseTag,
  evaluateFeishu4dshLatestRelease,
  resolveFeishu4dshConnectorRelease,
  verifyFeishu4dshConnectorAsset,
} from '../feishu4dsh-connector-release.mjs'

describe('feishu4dsh standalone connector releases', () => {
  it('pins the connector and its SHE client packages to immutable release assets', () => {
    const release = resolveFeishu4dshConnectorRelease(DEFAULT_FEISHU4DSH_CONNECTOR_VERSION)
    expect(release).toMatchObject({
      version: '0.24.2',
      tag: 'connector-v0.24.2',
      npmDependencies: [{ name: 'dingtalk-stream', version: '2.1.6-beta.1' }],
    })
    expect(release.assets.map(asset => asset.packageName)).toEqual([
      'feishu4dsh',
      '@she/client',
      '@she/protocol',
    ])
    for (const asset of release.assets) {
      expect(asset.url).toMatch(/^https:\/\/github\.com\/pancong0711\/(?:feishu4dsh|she)\/releases\/download\//)
      expect(asset.fileName).toMatch(/^[A-Za-z0-9@._-]+\.tgz$/)
      expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/)
    }
    expect(FEISHU4DSH_CONNECTOR_RELEASES['0.24.2']).toBe(release)
  })

  it('rejects unknown or unsafe versions instead of turning them into npm specs', () => {
    expect(() => resolveFeishu4dshConnectorRelease('0.24.3')).toThrow(/not a pinned/)
    expect(() => resolveFeishu4dshConnectorRelease('--registry=https://evil.invalid')).toThrow(/invalid/)
    expect(() => resolveFeishu4dshConnectorRelease('')).toThrow(/invalid/)
  })

  it('verifies archive bytes against the pinned SHA-256', () => {
    const owner = resolveFeishu4dshConnectorRelease()
    const bytes = Buffer.from('release archive bytes')
    const asset = {
      packageName: 'feishu4dsh',
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }
    expect(verifyFeishu4dshConnectorAsset(bytes, asset)).toBe(asset.sha256)
    expect(() => verifyFeishu4dshConnectorAsset(Buffer.from('tampered'), asset)).toThrow(/SHA-256 mismatch/)
  })

  it('treats latest as the latest SHE-verified connector release', () => {
    expect(LATEST_FEISHU4DSH_CONNECTOR_VERSION).toBe('0.24.2')
    expect(resolveFeishu4dshConnectorRelease('latest')).toBe(FEISHU4DSH_CONNECTOR_RELEASES[LATEST_FEISHU4DSH_CONNECTOR_VERSION])
  })

  it('reads the connector version from the release tag', () => {
    expect(connectorVersionFromReleaseTag('connector-v0.24.2')).toBe('0.24.2')
    expect(connectorVersionFromReleaseTag('v0.24.2')).toBeUndefined()
    expect(connectorVersionFromReleaseTag('connector-v--bad')).toBeUndefined()
  })

  it('reports upstream latest and only marks pinned versions as installable', () => {
    const latest = evaluateFeishu4dshLatestRelease({
      tag_name: 'connector-v0.24.2',
      html_url: 'https://github.com/pancong0711/feishu4dsh/releases/tag/connector-v0.24.2',
      published_at: '2026-12-03T08:09:51Z',
      assets: [
        { name: 'feishu4dsh-0.24.2.tgz', size: 881111 },
        { name: 'SHA256SUMS-feishu4dsh-0.24.2.txt', size: 88 },
      ],
    })
    expect(latest).toMatchObject({
      status: 'up_to_date',
      upstreamVersion: '0.24.2',
      verifiedVersion: '0.24.2',
      installable: true,
      updateAvailable: false,
      checksumAvailable: true,
    })
    const unverified = evaluateFeishu4dshLatestRelease({
      tag_name: 'connector-v0.24.3',
      html_url: 'https://example.invalid/release',
      assets: [{ name: 'feishu4dsh-0.24.3.tgz', size: 1 }],
    })
    expect(unverified).toMatchObject({
      status: 'newer_unverified',
      upstreamVersion: '0.24.3',
      verifiedVersion: '0.24.2',
      installable: false,
      updateAvailable: true,
      checksumAvailable: false,
    })
  })

})
