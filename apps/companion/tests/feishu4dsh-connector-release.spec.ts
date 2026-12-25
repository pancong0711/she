import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free companion ESM helper
import {
  DEFAULT_FEISHU4DSH_CONNECTOR_VERSION,
  FEISHU4DSH_CONNECTOR_RELEASES,
  LATEST_FEISHU4DSH_CONNECTOR_VERSION,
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
      version: '0.30.0',
      tag: 'connector-v0.30.0',
      npmDependencies: [{ name: 'dingtalk-stream', version: '2.1.6-beta.1' }],
    })
    expect(release.assets.map(asset => asset.packageName)).toEqual([
      'feishu4dsh',
      '@she/client',
      '@she/protocol',
    ])
    for (const asset of release.assets) {
      expect(asset.url).toMatch(/^https:\/\/pancong0711\.github\.io\/she\/connectors\/0\.30\.0\//)
      expect(asset.fallbackUrl).toMatch(/^https:\/\/github\.com\/pancong0711\/(?:feishu4dsh|she)\/releases\/download\//)
      expect(asset.fileName).toMatch(/^[A-Za-z0-9@._-]+\.tgz$/)
      expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/)
    }
    expect(FEISHU4DSH_CONNECTOR_RELEASES['0.30.0']).toBe(release)
    expect(release.assets.find(asset => asset.id === 'connector')?.sha256).toBe('dadc4c5168a6894bcd4e961315ae33023e0c0f3651778020b4340a883573b832')
    expect(release.assets.find(asset => asset.id === 'she-client')?.sha256).toBe('97cb01b2d0b1311f7d585b0ab60296ebca65978b020f747b0397af2f3e94298b')
    expect(release.assets.find(asset => asset.id === 'she-protocol')?.sha256).toBe('34a4130c71b01708085907a53db5e548c2305933310aaf27c28723b1ea57418e')
  })

  it('rejects unknown or unsafe versions instead of turning them into npm specs', () => {
    expect(() => resolveFeishu4dshConnectorRelease('0.27.2')).toThrow(/not a pinned/)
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
    expect(LATEST_FEISHU4DSH_CONNECTOR_VERSION).toBe('0.30.0')
    expect(resolveFeishu4dshConnectorRelease('latest')).toBe(FEISHU4DSH_CONNECTOR_RELEASES[LATEST_FEISHU4DSH_CONNECTOR_VERSION])
  })

  it('reads the connector version from the release tag', () => {
    expect(connectorVersionFromReleaseTag('connector-v0.24.2')).toBe('0.24.2')
    expect(connectorVersionFromReleaseTag('v0.24.2')).toBeUndefined()
    expect(connectorVersionFromReleaseTag('connector-v--bad')).toBeUndefined()
  })

  it('reports upstream latest and only marks pinned versions as installable', () => {
    const latest = evaluateFeishu4dshLatestRelease({
      tag_name: 'connector-v0.30.0',
      html_url: 'https://github.com/pancong0711/feishu4dsh/releases/tag/connector-v0.30.0',
      published_at: '2026-12-24T14:52:50Z',
      assets: [
        { name: 'feishu4dsh-0.30.0.tgz', size: 734680 },
        { name: 'SHA256SUMS-feishu4dsh-0.30.0.txt', size: 88 },
      ],
    })
    expect(latest).toMatchObject({
      status: 'up_to_date',
      upstreamVersion: '0.30.0',
      verifiedVersion: '0.30.0',
      installable: true,
      updateAvailable: false,
      checksumAvailable: true,
    })
    const unverified = evaluateFeishu4dshLatestRelease({
      tag_name: 'connector-v0.30.1',
      html_url: 'https://example.invalid/release',
      assets: [{ name: 'feishu4dsh-0.30.1.tgz', size: 1 }],
    })
    expect(unverified).toMatchObject({
      status: 'newer_unverified',
      upstreamVersion: '0.30.1',
      verifiedVersion: '0.30.0',
      installable: false,
      updateAvailable: true,
      checksumAvailable: false,
    })
  })

})
