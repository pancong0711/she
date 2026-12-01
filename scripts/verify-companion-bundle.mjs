#!/usr/bin/env node
/** Verify that a staged companion bundle is self-contained and can resolve runtime imports. */

import { access, readFile, readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const RELATIVE_IMPORT = /(?:from\s*|import\s*\(?\s*)['"](\.[^'"]+)['"]/g

async function exists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function walkMjs(directory) {
  const files = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await walkMjs(path))
    else if (entry.isFile() && entry.name.endsWith('.mjs')) files.push(path)
  }
  return files
}

/**
 * Validate a staged companion directory.
 *
 * This catches the class of release failure where server.mjs imports a helper
 * that exists in the source tree but was omitted from the built archive. Node
 * only discovers it after the supervisor has switched `current`, exits and
 * rolls back, leaving the user on the previous version.
 */
export async function verifyCompanionBundle(bundleRoot, options = {}) {
  const root = resolve(String(bundleRoot ?? ''))
  const failures = []
  const required = [
    'VERSION',
    'apps/companion/package.json',
    'apps/companion/server.mjs',
    'apps/pwa/dist/index.html',
  ]
  for (const relative of required) {
    if (!await exists(join(root, relative))) failures.push(`missing required file: ${relative}`)
  }

  const expectedVersion = options.expectedVersion === undefined ? undefined : String(options.expectedVersion).trim()
  if (expectedVersion !== undefined && await exists(join(root, 'VERSION'))) {
    const version = (await readFile(join(root, 'VERSION'), 'utf8')).trim()
    if (version !== expectedVersion) failures.push(`VERSION mismatch: expected ${expectedVersion} got ${version}`)
    try {
      const pkg = JSON.parse(await readFile(join(root, 'apps/companion/package.json'), 'utf8'))
      if (pkg.version !== expectedVersion) failures.push(`package.json version mismatch: expected ${expectedVersion} got ${String(pkg.version)}`)
    } catch (error) {
      failures.push(`invalid apps/companion/package.json: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const companionRoot = join(root, 'apps/companion')
  if (await exists(companionRoot)) {
    for (const file of await walkMjs(companionRoot)) {
      const source = await readFile(file, 'utf8')
      for (const match of source.matchAll(RELATIVE_IMPORT)) {
        const specifier = match[1]
        if (specifier === undefined) continue
        const target = resolve(dirname(file), specifier)
        if (!await exists(target)) {
          failures.push(`unresolved import: ${file.slice(root.length + 1)} -> ${specifier}`)
        }
      }
    }
  }

  if (failures.length > 0) throw new Error(`invalid companion bundle ${root}:\n- ${failures.join('\n- ')}`)
  return { root, version: expectedVersion }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bundleRoot = process.argv[2]
  const expectedIndex = process.argv.indexOf('--expected-version')
  const expectedVersion = expectedIndex >= 0 ? process.argv[expectedIndex + 1] : undefined
  if (bundleRoot === undefined) {
    process.stderr.write('usage: node scripts/verify-companion-bundle.mjs <bundle-root> [--expected-version <version>]\n')
    process.exit(2)
  }
  try {
    const result = await verifyCompanionBundle(bundleRoot, expectedVersion === undefined ? {} : { expectedVersion })
    process.stdout.write(`verified companion bundle${result.version === undefined ? '' : ` ${result.version}`}: ${result.root}\n`)
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  }
}
