import { createHash } from 'node:crypto'

const FEISHU4DSH_RELEASE_BASE = 'https://github.com/pancong0711/feishu4dsh/releases/download'
const SHE_RELEASE_BASE = 'https://github.com/pancong0711/she/releases/download'

/**
 * Standalone connector release assets are pinned here rather than resolved from
 * a mutable npm tag. feishu4dsh is distributed from GitHub Releases, not npm,
 * and its SHE client packages must be installed from the same pinned release
 * set so the connector never silently picks a different protocol package.
 */
export const FEISHU4DSH_CONNECTOR_RELEASES = Object.freeze({
  '0.24.2': Object.freeze({
    version: '0.24.2',
    tag: 'connector-v0.24.2',
    assets: Object.freeze([
      Object.freeze({
        id: 'connector',
        packageName: 'feishu4dsh',
        fileName: 'feishu4dsh-0.24.2.tgz',
        url: `${FEISHU4DSH_RELEASE_BASE}/connector-v0.24.2/feishu4dsh-0.24.2.tgz`,
        sha256: '8551d32068ed4c92627e98f2993c2a9c58ffa3a3e4e070a5f41ea6d1900bd372',
      }),
      Object.freeze({
        id: 'she-client',
        packageName: '@she/client',
        fileName: 'she-client-0.1.2.tgz',
        url: `${SHE_RELEASE_BASE}/v0.1.1-packages.1/she-client-0.1.2.tgz`,
        sha256: 'ee672ac15474241e659f4192555bd06d88734dca4168ec6012252d77c38b57b0',
      }),
      Object.freeze({
        id: 'she-protocol',
        packageName: '@she/protocol',
        fileName: 'she-protocol-0.1.1.tgz',
        url: `${SHE_RELEASE_BASE}/v0.1.1-packages.1/she-protocol-0.1.1.tgz`,
        sha256: 'e91d023bc47a1745561f5403f900061fce8eececf56e6705539c9aece3b0b0f9',
      }),
    ]),
    npmDependencies: Object.freeze([
      Object.freeze({ name: 'dingtalk-stream', version: '2.1.6-beta.1' }),
    ]),
  }),
})

export const LATEST_FEISHU4DSH_CONNECTOR_VERSION = '0.24.2'
export const DEFAULT_FEISHU4DSH_CONNECTOR_VERSION = LATEST_FEISHU4DSH_CONNECTOR_VERSION

function compareConnectorVersions(left, right) {
  const parse = value => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(value ?? '').trim())
    return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])]
  }
  const a = parse(left)
  const b = parse(right)
  if (a === undefined || b === undefined) return undefined
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1
  }
  return 0
}

export function connectorVersionFromReleaseTag(tag) {
  const match = /^connector-v(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/.exec(String(tag ?? '').trim())
  return match === null ? undefined : match[1]
}

/**
 * Evaluate GitHub's latest connector release against SHE's reviewed allowlist.
 * Detection is read-only: an upstream version is never auto-installed unless it
 * has a pinned entry with a reviewed URL and SHA-256.
 */
export function evaluateFeishu4dshLatestRelease(release) {
  if (typeof release !== 'object' || release === null || Array.isArray(release)) {
    return { status: 'unavailable', checkedAt: Date.now(), error: 'upstream release metadata is invalid' }
  }
  const version = connectorVersionFromReleaseTag(release.tag_name)
  if (version === undefined) {
    return { status: 'unavailable', checkedAt: Date.now(), error: 'upstream latest release is not a connector release' }
  }
  const assets = Array.isArray(release.assets) ? release.assets : []
  const bundleAsset = assets.find(asset => asset?.name === `feishu4dsh-${version}.tgz`)
  const checksumAsset = assets.find(asset => asset?.name === `SHA256SUMS-feishu4dsh-${version}.txt`)
  const pinnedRelease = FEISHU4DSH_CONNECTOR_RELEASES[version]
  const comparison = compareConnectorVersions(version, LATEST_FEISHU4DSH_CONNECTOR_VERSION)
  const status = comparison === 1
    ? (pinnedRelease === undefined ? 'newer_unverified' : 'newer_verified')
    : 'up_to_date'
  return {
    status,
    checkedAt: Date.now(),
    upstreamVersion: version,
    upstreamTag: release.tag_name,
    upstreamUrl: typeof release.html_url === 'string' ? release.html_url : null,
    publishedAt: typeof release.published_at === 'string' ? release.published_at : null,
    assetName: typeof bundleAsset?.name === 'string' ? bundleAsset.name : null,
    assetBytes: Number.isSafeInteger(bundleAsset?.size) ? bundleAsset.size : null,
    checksumAvailable: checksumAsset !== undefined,
    verifiedVersion: LATEST_FEISHU4DSH_CONNECTOR_VERSION,
    installable: pinnedRelease !== undefined,
    updateAvailable: comparison === 1,
  }
}

export function resolveFeishu4dshConnectorRelease(version = DEFAULT_FEISHU4DSH_CONNECTOR_VERSION) {
  const requested = String(version ?? '').trim()
  if (!/^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/.test(requested)) {
    throw new Error('feishu4dsh connector version is invalid')
  }
  // `latest` means latest SHE-verified connector release, never a mutable
  // upstream tag. New upstream releases are adopted by adding a pinned entry
  // with a reviewed SHA-256 and advancing this alias in a SHE release.
  const resolved = requested === 'latest' || requested === 'stable'
    ? LATEST_FEISHU4DSH_CONNECTOR_VERSION
    : requested
  const release = FEISHU4DSH_CONNECTOR_RELEASES[resolved]
  if (release === undefined) {
    throw new Error(`feishu4dsh connector version ${requested} is not a pinned SHE-supported release`)
  }
  return release
}

export function verifyFeishu4dshConnectorAsset(bytes, asset) {
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (actual !== asset.sha256) {
    throw new Error(`${asset.packageName} archive SHA-256 mismatch: expected ${asset.sha256} got ${actual}`)
  }
  return actual
}
