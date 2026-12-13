/** Pure helpers for page-driven companion update checks. */

function parseVersionIdentity(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(value ?? '').trim())
  if (match === null) return undefined
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  }
}

export function parseVersion(value) {
  return parseVersionIdentity(value)?.core
}

export function compareVersions(left, right) {
  const a = parseVersionIdentity(left)
  const b = parseVersionIdentity(right)
  if (a === undefined || b === undefined) return undefined
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] < b.core[index] ? -1 : 1
  }
  // Semver prerelease precedence: a release sorts after its prereleases, and
  // identifiers compare numerically when both are numeric. This matters for
  // same-line dev releases such as 0.8.13-dev.1 -> 0.8.13-dev.2.
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const leftIdentifier = a.prerelease[index]
    const rightIdentifier = b.prerelease[index]
    if (leftIdentifier === undefined) return -1
    if (rightIdentifier === undefined) return 1
    const leftNumeric = /^\d+$/.test(leftIdentifier)
    const rightNumeric = /^\d+$/.test(rightIdentifier)
    if (leftNumeric && rightNumeric) {
      const leftNumber = Number(leftIdentifier)
      const rightNumber = Number(rightIdentifier)
      if (leftNumber !== rightNumber) return leftNumber < rightNumber ? -1 : 1
      continue
    }
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
    if (leftIdentifier !== rightIdentifier) return leftIdentifier < rightIdentifier ? -1 : 1
  }
  return 0
}

export function releaseMetadataOf(manifest) {
  return {
    ...(typeof manifest?.channel === 'string' ? { channel: manifest.channel } : {}),
    ...(Number.isSafeInteger(manifest?.buildId) ? { buildId: manifest.buildId } : {}),
    ...(typeof manifest?.commit === 'string' ? { commit: manifest.commit } : {}),
  }
}

export function validateReleaseMetadata(value, label = 'release manifest') {
  if (value?.channel !== undefined && !['stable', 'dev', 'preview'].includes(value.channel)) {
    throw new Error(`${label} channel is invalid`)
  }
  if (value?.buildId !== undefined && (!Number.isSafeInteger(value.buildId) || value.buildId < 0)) {
    throw new Error(`${label} buildId is invalid`)
  }
  if (value?.commit !== undefined && !/^[a-f0-9]{7,64}$/i.test(String(value.commit))) {
    throw new Error(`${label} commit is invalid`)
  }
}

export function validateCompanionManifest(manifest) {
  if (manifest?.schema !== 1 || manifest?.name !== 'she-companion') throw new Error('invalid companion manifest')
  if (parseVersion(manifest.version) === undefined) throw new Error('companion manifest version is invalid')
  validateReleaseMetadata(manifest)
  if (typeof manifest.bundle?.file !== 'string' || manifest.bundle.file.trim() === '') throw new Error('companion manifest bundle.file is missing')
  if (manifest.bundle.url !== undefined && (typeof manifest.bundle.url !== 'string' || manifest.bundle.url.trim() === '')) {
    throw new Error('companion manifest bundle.url is invalid')
  }
  if (manifest.bundle.fallbackUrl !== undefined && (typeof manifest.bundle.fallbackUrl !== 'string' || manifest.bundle.fallbackUrl.trim() === '')) {
    throw new Error('companion manifest bundle.fallbackUrl is invalid')
  }
  if (!/^[a-f0-9]{64}$/i.test(String(manifest.bundle?.sha256 ?? ''))) throw new Error('companion manifest bundle.sha256 is invalid')
  return manifest
}

/**
 * Resolve one release asset URL.
 *
 * The stable Pages channel manifest intentionally carries absolute release URLs
 * because its own directory does not host the companion bundle. Older manifests
 * may omit `url`; in that case keep the historical relative-to-manifest fallback.
 */
export function resolveCompanionAssetUrl(manifestUrl, asset, label = 'asset') {
  if (typeof asset?.file !== 'string' || asset.file.trim() === '') throw new Error(`companion manifest ${label}.file is missing`)
  const declared = typeof asset.url === 'string' ? asset.url.trim() : ''
  let url
  try {
    url = new URL(declared === '' ? asset.file : declared, manifestUrl)
  } catch {
    throw new Error(`companion manifest ${label}.url is invalid`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:' && url.protocol !== 'file:') {
    throw new Error(`companion manifest ${label}.url must use http(s) or file://`)
  }
  return url.href
}

export function resolveCompanionAssetFallbackUrl(manifestUrl, asset, label = 'asset') {
  const declared = typeof asset?.fallbackUrl === 'string' ? asset.fallbackUrl.trim() : ''
  if (declared === '') return undefined
  let url
  try {
    url = new URL(declared, manifestUrl)
  } catch {
    throw new Error(`companion manifest ${label}.fallbackUrl is invalid`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:' && url.protocol !== 'file:') {
    throw new Error(`companion manifest ${label}.fallbackUrl must use http(s) or file://`)
  }
  return url.href
}

export function companionAssetUrls(manifestUrl, asset, label = 'asset') {
  const primary = resolveCompanionAssetUrl(manifestUrl, asset, label)
  const fallback = resolveCompanionAssetFallbackUrl(manifestUrl, asset, label)
  return fallback === undefined || fallback === primary ? [primary] : [primary, fallback]
}

export function resolveCompanionBundleUrl(manifestUrl, manifest) {
  return resolveCompanionAssetUrl(manifestUrl, manifest?.bundle, 'bundle')
}

export function resolveCompanionLauncherUrl(manifestUrl, manifest) {
  return resolveCompanionAssetUrl(manifestUrl, manifest?.launcher, 'launcher')
}

const SHE_PAGES_ORIGIN = 'https://pancong0711.github.io'
const SHE_COMPANION_CHANNEL_MANIFEST = `${SHE_PAGES_ORIGIN}/she/companion-release-manifest.json`
const SHE_COMPANION_CHANNEL_MANIFEST_PATHS = new Set([
  '/she/companion-release-manifest.json',
  '/she/dev/companion-release-manifest.json',
  '/she/preview/companion-release-manifest.json',
])

export function validateCompanionManifestUrl(value) {
  const text = String(value ?? '').trim()
  if (text.startsWith('file://')) return text
  let url
  try { url = new URL(text) } catch { throw new Error('companion manifest URL is invalid') }
  // The stable/dev companion channels live on GitHub Pages so core/packages
  // releases cannot steal the repository-level GitHub "latest" pointer.
  if (url.origin === SHE_PAGES_ORIGIN && SHE_COMPANION_CHANNEL_MANIFEST_PATHS.has(url.pathname)) return text
  // Local preview releases are used by test machines only. Keep this narrow:
  // loopback HTTP(S) manifest URLs are allowed for dev-channel validation.
  if ((url.protocol === 'http:' || url.protocol === 'https:')
    && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)) return text
  if (url.protocol !== 'https:' || url.hostname !== 'github.com') {
    throw new Error('companion manifest URL must be a SHE Pages channel or an https://github.com release URL')
  }
  if (!url.pathname.startsWith('/pancong0711/she/releases/download/')) {
    throw new Error('companion manifest URL must point to the SHE GitHub release downloads')
  }
  return text
}
