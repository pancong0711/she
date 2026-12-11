import { readFile, readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()

async function sourceFiles(directory: string): Promise<string[]> {
  const result: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'tests') continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) result.push(...await sourceFiles(path))
    else if (/\.(ts|mjs|vue)$/.test(entry.name)) result.push(path)
  }
  return result
}

async function importsOf(path: string): Promise<string[]> {
  const text = await readFile(path, 'utf8')
  const imports: string[] = []
  const patterns = [
    /from\s+['"]([^'"]+)['"]/g,
    /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  for (const pattern of patterns) {
    let match: RegExpExecArray | null
    while ((match = pattern.exec(text)) !== null) {
      if (match[1] !== undefined) imports.push(match[1])
    }
  }
  return imports
}

async function assertOnlyPackages(directory: string, allowed: readonly string[]): Promise<void> {
  const violations: string[] = []
  const allowedSet = new Set(allowed)
  for (const path of await sourceFiles(join(ROOT, directory))) {
    for (const specifier of await importsOf(path)) {
      if (!specifier.startsWith('@she/')) continue
      const pkg = specifier.split('/').slice(0, 2).join('/')
      if (!allowedSet.has(pkg)) violations.push(`${relative(ROOT, path)} -> ${specifier}`)
    }
  }
  expect(violations).toEqual([])
}

describe('architecture boundaries', () => {
  it('keeps protocol free of implementation packages', async () => {
    await assertOnlyPackages('packages/protocol/src', [])
  })

  it('keeps core dependent only on protocol', async () => {
    await assertOnlyPackages('packages/core/src', ['@she/protocol'])
  })

  it('keeps control services on core/protocol/agent-sdk', async () => {
    await assertOnlyPackages('packages/control/src', ['@she/protocol', '@she/core', '@she/agent-sdk', '@she/approval'])
  })

  it('keeps sqlite implementation on core/protocol', async () => {
    await assertOnlyPackages('packages/store-sqlite/src', ['@she/protocol', '@she/core'])
  })

  it('keeps companion independent of workspace control packages', async () => {
    await assertOnlyPackages('apps/companion', [])
  })

  it('keeps PWA pages out of the application shell', async () => {
    const violations: string[] = []
    for (const path of await sourceFiles(join(ROOT, 'apps/pwa/src/pages'))) {
      if ((await importsOf(path)).some(specifier => specifier.endsWith('/App.vue') || specifier === './App.vue')) {
        violations.push(relative(ROOT, path))
      }
    }
    expect(violations).toEqual([])
  })

  it('keeps PWA API domains from importing the API facade', async () => {
    const violations: string[] = []
    for (const path of await sourceFiles(join(ROOT, 'apps/pwa/src/api'))) {
      if ((await importsOf(path)).some(specifier => specifier === '../api' || specifier === '../api.ts' || specifier.endsWith('/api.ts'))) {
        violations.push(relative(ROOT, path))
      }
    }
    expect(violations).toEqual([])
  })

  it('keeps sandbox runtime drivers independent of the agent runtime manager', async () => {
    const violations: string[] = []
    for (const path of await sourceFiles(join(ROOT, 'apps/control-plane/src/agent-runtime'))) {
      if ((await importsOf(path)).some(specifier => specifier.endsWith('/agent-runtime-manager.js') || specifier === '../agent-runtime-manager.js')) {
        violations.push(relative(ROOT, path))
      }
    }
    expect(violations).toEqual([])
  })

  it('keeps HTTP route modules independent of the server composition root', async () => {
    const violations: string[] = []
    for (const path of await sourceFiles(join(ROOT, 'apps/control-plane/src/routes'))) {
      if ((await importsOf(path)).some(specifier => specifier.endsWith('/server.js') || specifier === '../server.js')) {
        violations.push(relative(ROOT, path))
      }
    }
    expect(violations).toEqual([])
  })

  it('keeps SQLite repositories independent of the store composition root', async () => {
    const violations: string[] = []
    for (const path of await sourceFiles(join(ROOT, 'packages/store-sqlite/src/repositories'))) {
      if ((await importsOf(path)).some(specifier => specifier.endsWith('/sqlite-store.js') || specifier === '../sqlite-store.js')) {
        violations.push(relative(ROOT, path))
      }
    }
    expect(violations).toEqual([])
  })
})
