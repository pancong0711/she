import { createHash } from 'node:crypto'
import { join } from 'node:path'

const FEISHU4DSH_RELEASE_BASE = 'https://github.com/pancong0711/feishu4dsh/releases/download'
const SHE_RELEASE_BASE = 'https://github.com/pancong0711/she/releases/download'
export const SHE_PAGES_BASE = 'https://pancong0711.github.io/she'

export function connectorAssetPagesPath(version, fileName) {
  return `connectors/${version}/${fileName}`
}

export function connectorAssetPagesUrl(version, fileName) {
  return `${SHE_PAGES_BASE}/${connectorAssetPagesPath(version, fileName)}`
}

/**
 * Candidate package.json paths for an npm global install prefix.
 *
 * POSIX uses `<prefix>/lib/node_modules`; Windows uses
 * `<prefix>/node_modules`. Keep both so connector status checks the real
 * resolved @she/client version instead of falling back to "unknown" on
 * Windows and reinstalling on every status probe.
 */
export function npmGlobalPackageJsonCandidates(prefix, packageName) {
  const packagePath = String(packageName ?? '').trim().split('/').filter(part => part !== '')
  if (prefix.trim() === '' || packagePath.length === 0) return []
  return [
    join(prefix, 'lib', 'node_modules', ...packagePath, 'package.json'),
    join(prefix, 'node_modules', ...packagePath, 'package.json'),
  ]
}

/**
 * Candidate paths in the same precedence order Node uses when resolving a
 * dependency from the connector package: nested `<connector>/node_modules`
 * first, then the hoisted npm prefix. A stale nested @she/client must be
 * visible to the installer fast-path check, otherwise the connector can keep
 * timing out its event stream even though the hoisted copy was upgraded.
 */
export function npmResolvedPackageJsonCandidates(prefix, requesterName, packageName) {
  const prefixText = String(prefix ?? '').trim()
  const requesterPath = String(requesterName ?? '').trim().split('/').filter(part => part !== '')
  const packagePath = String(packageName ?? '').trim().split('/').filter(part => part !== '')
  if (prefixText === '' || requesterPath.length === 0 || packagePath.length === 0) return []
  return [
    join(prefixText, 'lib', 'node_modules', ...requesterPath, 'node_modules', ...packagePath, 'package.json'),
    join(prefixText, 'lib', 'node_modules', ...packagePath, 'package.json'),
    join(prefixText, 'node_modules', ...requesterPath, 'node_modules', ...packagePath, 'package.json'),
    join(prefixText, 'node_modules', ...packagePath, 'package.json'),
  ]
}

function pinnedAsset(input) {
  return Object.freeze({
    id: input.id,
    packageName: input.packageName,
    fileName: input.fileName,
    url: connectorAssetPagesUrl(input.version, input.fileName),
    fallbackUrl: input.fallbackUrl,
    sha256: input.sha256,
  })
}

/**
 * Standalone connector release assets are pinned here rather than resolved from
 * a mutable npm tag. feishu4dsh is distributed from GitHub Releases, not npm,
 * and its SHE client packages must be installed from the same pinned release
 * set so the connector never silently picks a different protocol package.
 *
 * `url` is the preferred Pages mirror; `fallbackUrl` is the immutable source
 * release asset. Both are verified against the same SHA-256 before use.
 *
 * Every pin also records the exact `@she/client` / `@she/protocol` versions
 * that release installs, so explicit installs of older allowlisted versions
 * validate against their own immutable package set instead of the latest pin.
 */
export const FEISHU4DSH_CONNECTOR_RELEASES = Object.freeze({
  '0.31.2': Object.freeze({
    version: '0.31.2',
    tag: 'connector-v0.31.2',
    sheClientVersion: '0.1.6',
    sheProtocolVersion: '0.1.4',
    assets: Object.freeze([
      pinnedAsset({
        version: '0.31.2',
        id: 'connector',
        packageName: 'feishu4dsh',
        fileName: 'feishu4dsh-0.31.2.tgz',
        fallbackUrl: `${FEISHU4DSH_RELEASE_BASE}/connector-v0.31.2/feishu4dsh-0.31.2.tgz`,
        sha256: '0e109441471c53678a3e16bc1554c3b52cafd938cda8693e9ae3ef780465939a',
      }),
      pinnedAsset({
        version: '0.31.2',
        id: 'she-client',
        packageName: '@she/client',
        fileName: 'she-client-0.1.6.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.6-packages.1/she-client-0.1.6.tgz`,
        sha256: 'ece643b6367fb1ed06f02cc218854ff1ef4e5b54eedd5a6aaeb56c4720e51cec',
      }),
      pinnedAsset({
        version: '0.31.2',
        id: 'she-protocol',
        packageName: '@she/protocol',
        fileName: 'she-protocol-0.1.4.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.6-packages.1/she-protocol-0.1.4.tgz`,
        sha256: '6456df3b787dca58f83e7aaec8d03913ea7944615cfcee4dcde72fe87bcd6f40',
      }),
    ]),
    npmDependencies: Object.freeze([
      Object.freeze({ name: 'dingtalk-stream', version: '2.1.6-beta.1' }),
    ]),
  }),
  '0.31.1': Object.freeze({
    version: '0.31.1',
    tag: 'connector-v0.31.1',
    sheClientVersion: '0.1.6',
    sheProtocolVersion: '0.1.4',
    assets: Object.freeze([
      pinnedAsset({
        version: '0.31.1',
        id: 'connector',
        packageName: 'feishu4dsh',
        fileName: 'feishu4dsh-0.31.1.tgz',
        fallbackUrl: `${FEISHU4DSH_RELEASE_BASE}/connector-v0.31.1/feishu4dsh-0.31.1.tgz`,
        sha256: '19ff159ce3425f26ee9a1766ff0e9823fbbd38d16c9bb3b14d5f8e02bcc293ca',
      }),
      pinnedAsset({
        version: '0.31.1',
        id: 'she-client',
        packageName: '@she/client',
        fileName: 'she-client-0.1.6.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.6-packages.1/she-client-0.1.6.tgz`,
        sha256: 'ece643b6367fb1ed06f02cc218854ff1ef4e5b54eedd5a6aaeb56c4720e51cec',
      }),
      pinnedAsset({
        version: '0.31.1',
        id: 'she-protocol',
        packageName: '@she/protocol',
        fileName: 'she-protocol-0.1.4.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.6-packages.1/she-protocol-0.1.4.tgz`,
        sha256: '6456df3b787dca58f83e7aaec8d03913ea7944615cfcee4dcde72fe87bcd6f40',
      }),
    ]),
    npmDependencies: Object.freeze([
      Object.freeze({ name: 'dingtalk-stream', version: '2.1.6-beta.1' }),
    ]),
  }),
  '0.30.2': Object.freeze({
    version: '0.30.2',
    tag: 'connector-v0.30.2',
    sheClientVersion: '0.1.6',
    sheProtocolVersion: '0.1.4',
    assets: Object.freeze([
      pinnedAsset({
        version: '0.30.2',
        id: 'connector',
        packageName: 'feishu4dsh',
        fileName: 'feishu4dsh-0.30.2.tgz',
        fallbackUrl: `${FEISHU4DSH_RELEASE_BASE}/connector-v0.30.2/feishu4dsh-0.30.2.tgz`,
        sha256: '26a4c3e79f45339824ba7986c30fa00863a015a81c2f6cabb4d47b43daa176e0',
      }),
      pinnedAsset({
        version: '0.30.2',
        id: 'she-client',
        packageName: '@she/client',
        fileName: 'she-client-0.1.6.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.6-packages.1/she-client-0.1.6.tgz`,
        sha256: 'ece643b6367fb1ed06f02cc218854ff1ef4e5b54eedd5a6aaeb56c4720e51cec',
      }),
      pinnedAsset({
        version: '0.30.2',
        id: 'she-protocol',
        packageName: '@she/protocol',
        fileName: 'she-protocol-0.1.4.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.6-packages.1/she-protocol-0.1.4.tgz`,
        sha256: '6456df3b787dca58f83e7aaec8d03913ea7944615cfcee4dcde72fe87bcd6f40',
      }),
    ]),
    npmDependencies: Object.freeze([
      Object.freeze({ name: 'dingtalk-stream', version: '2.1.6-beta.1' }),
    ]),
  }),
  '0.30.1': Object.freeze({
    version: '0.30.1',
    tag: 'connector-v0.30.1',
    sheClientVersion: '0.1.6',
    sheProtocolVersion: '0.1.4',
    assets: Object.freeze([
      pinnedAsset({
        version: '0.30.1',
        id: 'connector',
        packageName: 'feishu4dsh',
        fileName: 'feishu4dsh-0.30.1.tgz',
        fallbackUrl: `${FEISHU4DSH_RELEASE_BASE}/connector-v0.30.1/feishu4dsh-0.30.1.tgz`,
        sha256: '846033a74ecf8a20193d98ea4775b2c396941ea394e690b15667900afee264b5',
      }),
      pinnedAsset({
        version: '0.30.1',
        id: 'she-client',
        packageName: '@she/client',
        fileName: 'she-client-0.1.6.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.6-packages.1/she-client-0.1.6.tgz`,
        sha256: 'ece643b6367fb1ed06f02cc218854ff1ef4e5b54eedd5a6aaeb56c4720e51cec',
      }),
      pinnedAsset({
        version: '0.30.1',
        id: 'she-protocol',
        packageName: '@she/protocol',
        fileName: 'she-protocol-0.1.4.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.6-packages.1/she-protocol-0.1.4.tgz`,
        sha256: '6456df3b787dca58f83e7aaec8d03913ea7944615cfcee4dcde72fe87bcd6f40',
      }),
    ]),
    npmDependencies: Object.freeze([
      Object.freeze({ name: 'dingtalk-stream', version: '2.1.6-beta.1' }),
    ]),
  }),
  '0.30.0': Object.freeze({
    version: '0.30.0',
    tag: 'connector-v0.30.0',
    sheClientVersion: '0.1.5',
    sheProtocolVersion: '0.1.3',
    assets: Object.freeze([
      pinnedAsset({
        version: '0.30.0',
        id: 'connector',
        packageName: 'feishu4dsh',
        fileName: 'feishu4dsh-0.30.0.tgz',
        fallbackUrl: `${FEISHU4DSH_RELEASE_BASE}/connector-v0.30.0/feishu4dsh-0.30.0.tgz`,
        sha256: 'dadc4c5168a6894bcd4e961315ae33023e0c0f3651778020b4340a883573b832',
      }),
      pinnedAsset({
        version: '0.30.0',
        id: 'she-client',
        packageName: '@she/client',
        fileName: 'she-client-0.1.5.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.5-packages.1/she-client-0.1.5.tgz`,
        sha256: '97cb01b2d0b1311f7d585b0ab60296ebca65978b020f747b0397af2f3e94298b',
      }),
      pinnedAsset({
        version: '0.30.0',
        id: 'she-protocol',
        packageName: '@she/protocol',
        fileName: 'she-protocol-0.1.3.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.5-packages.1/she-protocol-0.1.3.tgz`,
        sha256: '34a4130c71b01708085907a53db5e548c2305933310aaf27c28723b1ea57418e',
      }),
    ]),
    npmDependencies: Object.freeze([
      Object.freeze({ name: 'dingtalk-stream', version: '2.1.6-beta.1' }),
    ]),
  }),
  '0.29.0': Object.freeze({
    version: '0.29.0',
    tag: 'connector-v0.29.0',
    sheClientVersion: '0.1.5',
    sheProtocolVersion: '0.1.3',
    assets: Object.freeze([
      pinnedAsset({
        version: '0.29.0',
        id: 'connector',
        packageName: 'feishu4dsh',
        fileName: 'feishu4dsh-0.29.0.tgz',
        fallbackUrl: `${FEISHU4DSH_RELEASE_BASE}/connector-v0.29.0/feishu4dsh-0.29.0.tgz`,
        sha256: 'de307c4a3589b9fdd7182faf202ff04ae294a980a6300cc8aeb42d014974d607',
      }),
      pinnedAsset({
        version: '0.29.0',
        id: 'she-client',
        packageName: '@she/client',
        fileName: 'she-client-0.1.5.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.5-packages.1/she-client-0.1.5.tgz`,
        sha256: '97cb01b2d0b1311f7d585b0ab60296ebca65978b020f747b0397af2f3e94298b',
      }),
      pinnedAsset({
        version: '0.29.0',
        id: 'she-protocol',
        packageName: '@she/protocol',
        fileName: 'she-protocol-0.1.3.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.5-packages.1/she-protocol-0.1.3.tgz`,
        sha256: '34a4130c71b01708085907a53db5e548c2305933310aaf27c28723b1ea57418e',
      }),
    ]),
    npmDependencies: Object.freeze([
      Object.freeze({ name: 'dingtalk-stream', version: '2.1.6-beta.1' }),
    ]),
  }),
  '0.27.3': Object.freeze({
    version: '0.27.3',
    tag: 'connector-v0.27.3',
    sheClientVersion: '0.1.4',
    sheProtocolVersion: '0.1.3',
    assets: Object.freeze([
      pinnedAsset({
        version: '0.27.3',
        id: 'connector',
        packageName: 'feishu4dsh',
        fileName: 'feishu4dsh-0.27.3.tgz',
        fallbackUrl: `${FEISHU4DSH_RELEASE_BASE}/connector-v0.27.3/feishu4dsh-0.27.3.tgz`,
        sha256: '34060ccd6e133bafb1d11f6927dc6496f150ad766f1a928f57479d98178ea6cf',
      }),
      pinnedAsset({
        version: '0.27.3',
        id: 'she-client',
        packageName: '@she/client',
        fileName: 'she-client-0.1.4.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.4-packages.1/she-client-0.1.4.tgz`,
        sha256: '79c1894ed2fe4fe139c796e768b73ee7c54241c36b24e7258cfbfeb9bbdf4dbf',
      }),
      pinnedAsset({
        version: '0.27.3',
        id: 'she-protocol',
        packageName: '@she/protocol',
        fileName: 'she-protocol-0.1.3.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.4-packages.1/she-protocol-0.1.3.tgz`,
        sha256: 'e5ab433c6e0212db07bfdba6fc4552e5cf1809625b54ab5f32e256e004509d0b',
      }),
    ]),
    npmDependencies: Object.freeze([
      Object.freeze({ name: 'dingtalk-stream', version: '2.1.6-beta.1' }),
    ]),
  }),
  '0.26.3': Object.freeze({
    version: '0.26.3',
    tag: 'connector-v0.26.3',
    sheClientVersion: '0.1.3',
    sheProtocolVersion: '0.1.2',
    assets: Object.freeze([
      pinnedAsset({
        version: '0.26.3',
        id: 'connector',
        packageName: 'feishu4dsh',
        fileName: 'feishu4dsh-0.26.3.tgz',
        fallbackUrl: `${FEISHU4DSH_RELEASE_BASE}/connector-v0.26.3/feishu4dsh-0.26.3.tgz`,
        sha256: '6f007bd0b09d432d0466aff080ba358080ce523d4fbc66849edc05018008c1b8',
      }),
      pinnedAsset({
        version: '0.26.3',
        id: 'she-client',
        packageName: '@she/client',
        fileName: 'she-client-0.1.3.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.3-packages.1/she-client-0.1.3.tgz`,
        sha256: '6cf01e920763bf07f31aa2b67aece00d594365ab41430c65b4887d2cc075134e',
      }),
      pinnedAsset({
        version: '0.26.3',
        id: 'she-protocol',
        packageName: '@she/protocol',
        fileName: 'she-protocol-0.1.2.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.2-packages.1/she-protocol-0.1.2.tgz`,
        sha256: 'b698b6d2c887d372533c10d2752f1b2aed684ef281d8b7ed1a89c45e9251babe',
      }),
    ]),
    npmDependencies: Object.freeze([
      Object.freeze({ name: 'dingtalk-stream', version: '2.1.6-beta.1' }),
    ]),
  }),
  '0.26.2': Object.freeze({
    version: '0.26.2',
    tag: 'connector-v0.26.2',
    sheClientVersion: '0.1.3',
    sheProtocolVersion: '0.1.2',
    assets: Object.freeze([
      pinnedAsset({
        version: '0.26.2',
        id: 'connector',
        packageName: 'feishu4dsh',
        fileName: 'feishu4dsh-0.26.2.tgz',
        fallbackUrl: `${FEISHU4DSH_RELEASE_BASE}/connector-v0.26.2/feishu4dsh-0.26.2.tgz`,
        sha256: '7b850266692baa031436aae93c6508f3d09fd3af71d9e6c3606545b57a088feb',
      }),
      pinnedAsset({
        version: '0.26.2',
        id: 'she-client',
        packageName: '@she/client',
        fileName: 'she-client-0.1.3.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.3-packages.1/she-client-0.1.3.tgz`,
        sha256: '6cf01e920763bf07f31aa2b67aece00d594365ab41430c65b4887d2cc075134e',
      }),
      pinnedAsset({
        version: '0.26.2',
        id: 'she-protocol',
        packageName: '@she/protocol',
        fileName: 'she-protocol-0.1.2.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.2-packages.1/she-protocol-0.1.2.tgz`,
        sha256: 'b698b6d2c887d372533c10d2752f1b2aed684ef281d8b7ed1a89c45e9251babe',
      }),
    ]),
    npmDependencies: Object.freeze([
      Object.freeze({ name: 'dingtalk-stream', version: '2.1.6-beta.1' }),
    ]),
  }),
  '0.26.0': Object.freeze({
    version: '0.26.0',
    tag: 'connector-v0.26.0',
    sheClientVersion: '0.1.3',
    sheProtocolVersion: '0.1.2',
    assets: Object.freeze([
      pinnedAsset({
        version: '0.26.0',
        id: 'connector',
        packageName: 'feishu4dsh',
        fileName: 'feishu4dsh-0.26.0.tgz',
        fallbackUrl: `${FEISHU4DSH_RELEASE_BASE}/connector-v0.26.0/feishu4dsh-0.26.0.tgz`,
        sha256: '8b6145500c2613b585454216bc35e6c310aa5fcdada2b5a2119552cfb838e72c',
      }),
      pinnedAsset({
        version: '0.26.0',
        id: 'she-client',
        packageName: '@she/client',
        fileName: 'she-client-0.1.3.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.3-packages.1/she-client-0.1.3.tgz`,
        sha256: '6cf01e920763bf07f31aa2b67aece00d594365ab41430c65b4887d2cc075134e',
      }),
      pinnedAsset({
        version: '0.26.0',
        id: 'she-protocol',
        packageName: '@she/protocol',
        fileName: 'she-protocol-0.1.2.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.2-packages.1/she-protocol-0.1.2.tgz`,
        sha256: 'b698b6d2c887d372533c10d2752f1b2aed684ef281d8b7ed1a89c45e9251babe',
      }),
    ]),
    npmDependencies: Object.freeze([
      Object.freeze({ name: 'dingtalk-stream', version: '2.1.6-beta.1' }),
    ]),
  }),
  '0.24.2': Object.freeze({
    version: '0.24.2',
    tag: 'connector-v0.24.2',
    sheClientVersion: '0.1.2',
    sheProtocolVersion: '0.1.1',
    assets: Object.freeze([
      pinnedAsset({
        version: '0.24.2',
        id: 'connector',
        packageName: 'feishu4dsh',
        fileName: 'feishu4dsh-0.24.2.tgz',
        fallbackUrl: `${FEISHU4DSH_RELEASE_BASE}/connector-v0.24.2/feishu4dsh-0.24.2.tgz`,
        sha256: '8551d32068ed4c92627e98f2993c2a9c58ffa3a3e4e070a5f41ea6d1900bd372',
      }),
      pinnedAsset({
        version: '0.24.2',
        id: 'she-client',
        packageName: '@she/client',
        fileName: 'she-client-0.1.2.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.1-packages.1/she-client-0.1.2.tgz`,
        sha256: 'ee672ac15474241e659f4192555bd06d88734dca4168ec6012252d77c38b57b0',
      }),
      pinnedAsset({
        version: '0.24.2',
        id: 'she-protocol',
        packageName: '@she/protocol',
        fileName: 'she-protocol-0.1.1.tgz',
        fallbackUrl: `${SHE_RELEASE_BASE}/v0.1.1-packages.1/she-protocol-0.1.1.tgz`,
        sha256: 'e91d023bc47a1745561f5403f900061fce8eececf56e6705539c9aece3b0b0f9',
      }),
    ]),
    npmDependencies: Object.freeze([
      Object.freeze({ name: 'dingtalk-stream', version: '2.1.6-beta.1' }),
    ]),
  }),
})

export const LATEST_FEISHU4DSH_CONNECTOR_VERSION = '0.31.2'
export const DEFAULT_FEISHU4DSH_CONNECTOR_VERSION = LATEST_FEISHU4DSH_CONNECTOR_VERSION
export const SHE_CONNECTOR_CLIENT_VERSION = FEISHU4DSH_CONNECTOR_RELEASES[LATEST_FEISHU4DSH_CONNECTOR_VERSION].sheClientVersion
export const SHE_CONNECTOR_PROTOCOL_VERSION = FEISHU4DSH_CONNECTOR_RELEASES[LATEST_FEISHU4DSH_CONNECTOR_VERSION].sheProtocolVersion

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

/**
 * True only when the installed connector binaries and BOTH resolved SHE
 * packages match the exact pinned release being installed. Explicit installs
 * of older allowlisted releases must validate against their own package set,
 * never against the latest release's versions.
 */
export function connectorInstallMatchesRelease(release, status) {
  return status?.installed === true
    && status.version === release.version
    && status.dingtalkVersion === release.version
    && status.sheClientVersion === release.sheClientVersion
    && status.sheProtocolVersion === release.sheProtocolVersion
}

/** First SHE package mismatch for a connector release, or undefined when valid. */
export function connectorPackageMismatch(release, status) {
  if (status?.sheClientVersion !== release.sheClientVersion) {
    return `installed feishu4dsh connector uses @she/client ${String(status?.sheClientVersion)}, expected ${release.sheClientVersion}; reinstall the connector to update its event-stream client`
  }
  if (status?.sheProtocolVersion !== release.sheProtocolVersion) {
    return `installed feishu4dsh connector uses @she/protocol ${String(status?.sheProtocolVersion)}, expected ${release.sheProtocolVersion}; reinstall the connector to update its approval/gateway contracts`
  }
  return undefined
}
