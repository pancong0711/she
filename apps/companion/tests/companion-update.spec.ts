import { describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free companion ESM helper
import {
  compareVersions,
  parseVersion,
  companionAssetUrls,
  resolveCompanionAssetUrl,
  releaseNeedsUpdate,
  resolveCompanionBundleUrl,
  selectChannelManifestUrl,
  withManifestCacheBuster,
  validateCompanionManifest,
  validateCompanionManifestUrl,
  validateCoreManifestUrl,
  validateReleaseAssetUrl,
} from '../companion-update.mjs'

describe('companion update helpers', () => {
  it('parses and compares companion versions', () => {
    expect(parseVersion('v0.3.0')).toEqual([0, 3, 0])
    expect(compareVersions('0.2.1', '0.3.0')).toBe(-1)
    expect(compareVersions('0.3.0', '0.3.0')).toBe(0)
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1)
    expect(compareVersions('0.8.13-dev.2', '0.8.13-dev.1')).toBe(1)
    expect(compareVersions('0.8.13-dev.1', '0.8.13-dev.2')).toBe(-1)
    expect(compareVersions('0.8.13-dev.10', '0.8.13-dev.2')).toBe(1)
    expect(compareVersions('0.8.13', '0.8.13-dev.2')).toBe(1)
    expect(compareVersions('0.8.13+build.2', '0.8.13')).toBe(0)
    expect(compareVersions('bad', '0.3.0')).toBeUndefined()
  })

  it('validates release manifests', () => {
    const manifest = {
      schema: 1,
      name: 'she-companion',
      version: '0.3.0',
      bundle: { file: 'she-companion-0.3.0.tar.gz', sha256: 'a'.repeat(64) },
    }
    expect(validateCompanionManifest(manifest)).toBe(manifest)
    expect(validateCompanionManifest({ ...manifest, channel: 'dev', buildId: 123, commit: 'a'.repeat(40) })).toMatchObject({ channel: 'dev', buildId: 123 })
    expect(() => validateCompanionManifest({ ...manifest, schema: 2 })).toThrow(/invalid/)
    expect(() => validateCompanionManifest({ ...manifest, channel: 'nightly' })).toThrow(/channel/)
    expect(() => validateCompanionManifest({ ...manifest, buildId: -1 })).toThrow(/buildId/)
  })

  it('uses absolute release asset URLs instead of the Pages channel directory', () => {
    const manifestUrl = 'https://pancong0711.github.io/she/companion-release-manifest.json'
    const manifest = {
      schema: 1,
      name: 'she-companion',
      version: '0.7.8',
      bundle: {
        file: 'she-companion-0.7.8.tar.gz',
        url: 'https://pancong0711.github.io/she/she-companion-0.7.8.tar.gz',
        fallbackUrl: 'https://github.com/pancong0711/she/releases/download/v0.7.8-companion.1/she-companion-0.7.8.tar.gz',
        sha256: 'a'.repeat(64),
      },
    }
    expect(resolveCompanionBundleUrl(manifestUrl, manifest)).toBe(manifest.bundle.url)
    expect(companionAssetUrls(manifestUrl, manifest.bundle)).toEqual([
      manifest.bundle.url,
      manifest.bundle.fallbackUrl,
    ])
    expect(resolveCompanionAssetUrl(manifestUrl, { file: 'fallback.tar.gz' })).toBe(
      'https://pancong0711.github.io/she/fallback.tar.gz',
    )
    expect(() => resolveCompanionAssetUrl(manifestUrl, { file: 'x', url: 'javascript:alert(1)' })).toThrow(/http/)
  })

  it('restricts update manifest URLs to SHE release downloads', () => {
    expect(validateCompanionManifestUrl('https://github.com/pancong0711/she/releases/download/v0.3.0-companion.1/companion-release-manifest.json'))
      .toContain('github.com/pancong0711/she')
    expect(validateCompanionManifestUrl('https://pancong0711.github.io/she/companion-release-manifest.json'))
      .toBe('https://pancong0711.github.io/she/companion-release-manifest.json')
    expect(validateCompanionManifestUrl('https://pancong0711.github.io/she/dev/companion-release-manifest.json'))
      .toBe('https://pancong0711.github.io/she/dev/companion-release-manifest.json')
    expect(validateCompanionManifestUrl('http://127.0.0.1:9099/companion/companion-release-manifest.json'))
      .toBe('http://127.0.0.1:9099/companion/companion-release-manifest.json')
    expect(() => validateCompanionManifestUrl('https://example.com/manifest.json')).toThrow(/github.com/)
    expect(() => validateCompanionManifestUrl('https://github.com/other/repo/releases/download/x/y')).toThrow(/SHE/)
  })
  it('restricts core manifest URLs and release assets to trusted release hosts', () => {
    expect(validateCoreManifestUrl('https://pancong0711.github.io/she/core-release-manifest.json'))
      .toBe('https://pancong0711.github.io/she/core-release-manifest.json')
    expect(validateCoreManifestUrl('https://pancong0711.github.io/she/dev/core-release-manifest.json'))
      .toBe('https://pancong0711.github.io/she/dev/core-release-manifest.json')
    expect(validateCoreManifestUrl('http://127.0.0.1:9099/core/core-release-manifest.json'))
      .toBe('http://127.0.0.1:9099/core/core-release-manifest.json')
    expect(() => validateCoreManifestUrl('https://attacker.example/core-release-manifest.json')).toThrow(/github.com/)
    expect(() => validateCoreManifestUrl('file:///tmp/core-release-manifest.json')).toThrow(/https:\/\//)
    expect(validateCoreManifestUrl('file:///tmp/core-release-manifest.json', { trusted: true }))
      .toBe('file:///tmp/core-release-manifest.json')
    expect(() => validateCoreManifestUrl('https://github.com/other/repo/releases/download/x/core-release-manifest.json'))
      .toThrow(/SHE/)
    const manifest = 'https://pancong0711.github.io/she/dev/core-release-manifest.json'
    expect(validateReleaseAssetUrl(manifest, 'https://pancong0711.github.io/she/dev/she-core.tar.gz'))
      .toContain('pancong0711.github.io')
    expect(validateReleaseAssetUrl(manifest, 'https://github.com/pancong0711/she/releases/download/dev/she-core.tar.gz'))
      .toContain('github.com/pancong0711/she')
    expect(() => validateReleaseAssetUrl(manifest, 'file:///tmp/evil.tar.gz')).toThrow(/file/)
    expect(() => validateReleaseAssetUrl(manifest, 'https://attacker.example/evil.tar.gz')).toThrow(/allowed/)
  })

  it('prefers semver over stale build ids and cache-busts remote manifests', () => {
    expect(releaseNeedsUpdate({
      availableVersion: '0.9.0-dev.1', currentVersion: '0.8.45-dev.1',
      availableBuildId: 1, currentBuildId: 99999999999999,
    })).toBe(true)
    expect(releaseNeedsUpdate({
      availableVersion: '0.8.45-dev.2', currentVersion: '0.8.45-dev.1',
    })).toBe(true)
    expect(releaseNeedsUpdate({
      availableVersion: '0.8.45-dev.1', currentVersion: '0.8.45-dev.1',
      availableBuildId: 200, currentBuildId: 100,
    })).toBe(true)
    expect(releaseNeedsUpdate({
      availableVersion: '0.8.45-dev.1', currentVersion: '0.8.45-dev.1',
      availableBuildId: 100, currentBuildId: 200,
    })).toBe(false)
    expect(withManifestCacheBuster('https://pancong0711.github.io/she/dev/core-release-manifest.json', 123))
      .toBe('https://pancong0711.github.io/she/dev/core-release-manifest.json?_she_ts=123')
    expect(withManifestCacheBuster('file:///tmp/core-release-manifest.json', 123))
      .toBe('file:///tmp/core-release-manifest.json')
  })

  it('switches explicit update channels without losing custom preview manifests', () => {
    const builtIn = {
      stable: 'https://pancong0711.github.io/she/core-release-manifest.json',
      dev: 'https://pancong0711.github.io/she/dev/core-release-manifest.json',
    }
    expect(selectChannelManifestUrl('dev', builtIn, builtIn.stable, true)).toBe(builtIn.dev)
    expect(selectChannelManifestUrl('stable', builtIn, builtIn.dev, true)).toBe(builtIn.stable)
    // Omitted channel keeps the operator-configured default.
    expect(selectChannelManifestUrl('stable', builtIn, builtIn.dev, false)).toBe(builtIn.dev)
    // Local/test preview manifests are preserved even for explicit channel switches.
    expect(selectChannelManifestUrl('dev', builtIn, 'file:///tmp/preview/core-release-manifest.json', true))
      .toBe('file:///tmp/preview/core-release-manifest.json')
    expect(selectChannelManifestUrl('stable', builtIn, 'http://127.0.0.1:9099/core-release-manifest.json', true))
      .toBe('http://127.0.0.1:9099/core-release-manifest.json')
  })
})
