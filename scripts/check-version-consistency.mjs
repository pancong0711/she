#!/usr/bin/env node
/** Fail when release-facing Companion/Core/PWA version markers drift. */
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')

async function read(path) {
  return await readFile(resolve(ROOT, path), 'utf8')
}

async function json(path) {
  return JSON.parse(await read(path))
}

function capture(text, regex, label) {
  const match = regex.exec(text)
  if (match?.[1] === undefined) throw new Error(`cannot find ${label}`)
  return match[1]
}

const companionPackage = await json('apps/companion/package.json')
const corePackage = await json('apps/control-plane/package.json')
const companionManifest = await json('apps/pwa/public/dev/companion-release-manifest.json')
const coreManifest = await json('apps/pwa/public/dev/core-release-manifest.json')
const pwaConstants = await read('apps/pwa/src/api/constants.ts')
const readme = await read('README.md')
const changelog = await read('CHANGELOG.md')

const companionVersion = companionPackage.version
const coreVersion = corePackage.version
const pwaCompanionVersion = capture(pwaConstants, /COMPANION_RELEASE_VERSION\s*=\s*'([^']+)'/, 'PWA COMPANION_RELEASE_VERSION')
const pwaBuildExpr = capture(pwaConstants, /PWA_BUILD_VERSION\s*=\s*([^\n]+)/, 'PWA_BUILD_VERSION')
const pwaCompanionVersionSource = /^([A-Z0-9_]+)$/.exec(pwaBuildExpr.trim())?.[1]
const pwaBuildVersion = pwaCompanionVersionSource === undefined
  ? capture(pwaBuildExpr, /^'([^']+)'$/, 'PWA_BUILD_VERSION literal')
  : pwaCompanionVersion
const readmeMatch = /当前 dev 通道：Companion `([^`]+)` \/ Core `([^`]+)`/.exec(readme)
const changelogVersion = capture(changelog, /^##\s+([^\s(]+)\s+\(/m, 'CHANGELOG first version')

const expectedCoreFile = `she-core-${coreVersion}.tar.gz`
const expectedCompanionFile = `she-companion-${companionVersion}.tar.gz`
const failures = []

function expectEqual(label, actual, expected) {
  if (actual !== expected) failures.push(`${label}: ${String(actual)} != ${String(expected)}`)
}

expectEqual('apps/companion/package.json vs PWA COMPANION_RELEASE_VERSION', companionVersion, pwaCompanionVersion)
expectEqual('PWA PWA_BUILD_VERSION', pwaBuildVersion, companionVersion)
expectEqual('PWA PWA_BUILD_VERSION source', pwaCompanionVersionSource, 'COMPANION_RELEASE_VERSION')
expectEqual('dev companion manifest version', companionManifest.version, companionVersion)
expectEqual('dev companion manifest bundle.file', companionManifest.bundle?.file, expectedCompanionFile)
expectEqual('apps/control-plane/package.json vs dev core manifest', coreVersion, coreManifest.version)
expectEqual('dev core manifest bundle.file', coreManifest.bundle?.file, expectedCoreFile)
expectEqual('README Companion version', readmeMatch?.[1], companionVersion)
expectEqual('README Core version', readmeMatch?.[2], coreVersion)
expectEqual('CHANGELOG first version', changelogVersion, companionVersion)

if (failures.length > 0) {
  process.stderr.write(`Version consistency check failed (${String(failures.length)}):\n${failures.map(item => `- ${item}`).join('\n')}\n`)
  process.exitCode = 1
} else {
  process.stdout.write(`Version consistency check passed: companion=${companionVersion}, core=${coreVersion}\n`)
}
