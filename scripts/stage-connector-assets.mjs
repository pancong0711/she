#!/usr/bin/env node
/** Stage pinned connector release assets into the Pages output for fast installs. */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  FEISHU4DSH_CONNECTOR_RELEASES,
  connectorAssetPagesPath,
  verifyFeishu4dshConnectorAsset,
} from '../apps/companion/feishu4dsh-connector-release.mjs'

const outRoot = resolve(process.argv[2] ?? 'apps/pwa/dist')
const requestedVersions = process.argv.slice(3).filter(value => !value.startsWith('-'))
const versions = requestedVersions.length > 0 ? requestedVersions : Object.keys(FEISHU4DSH_CONNECTOR_RELEASES)

async function fetchWithRetry(url, attempts = 5) {
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        redirect: 'follow',
        headers: { 'user-agent': 'she-connector-asset-stager' },
        signal: AbortSignal.timeout(120_000),
      })
      if (!response.ok) throw new Error(`HTTP ${String(response.status)}`)
      return Buffer.from(await response.arrayBuffer())
    } catch (error) {
      lastError = error
      if (attempt < attempts) await new Promise(resolvePromise => setTimeout(resolvePromise, 1_000 * attempt))
    }
  }
  throw new Error(`failed to download ${url}: ${lastError instanceof Error ? lastError.message : String(lastError)}`)
}

for (const version of versions) {
  const release = FEISHU4DSH_CONNECTOR_RELEASES[version]
  if (release === undefined) throw new Error(`connector release is not pinned: ${version}`)
  for (const asset of release.assets) {
    const target = join(outRoot, connectorAssetPagesPath(version, asset.fileName))
    let bytes
    try {
      bytes = await readFile(target)
      verifyFeishu4dshConnectorAsset(bytes, asset)
      console.log(`cached ${asset.fileName}: ${asset.sha256}`)
      continue
    } catch {
      // Missing or invalid mirror file: fetch the immutable source asset.
    }
    console.log(`staging ${asset.fileName} from ${asset.fallbackUrl}`)
    bytes = await fetchWithRetry(asset.fallbackUrl)
    verifyFeishu4dshConnectorAsset(bytes, asset)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, bytes, { mode: 0o644 })
    console.log(`staged ${asset.fileName}: ${bytes.length} bytes sha256=${asset.sha256}`)
  }
}
