#!/usr/bin/env node
/** Pack public @she packages without invoking pnpm's dependency-status install. */
import { execFile } from 'node:child_process'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const root = resolve(dirname(new URL(import.meta.url).pathname), '..')
const outDir = resolve(process.argv[2] ?? join(root, 'artifacts', 'packages'))
const packages = [
  { dir: 'packages/protocol', name: '@she/protocol', version: '0.1.3' },
  { dir: 'packages/client', name: '@she/client', version: '0.1.4' },
  { dir: 'packages/gateway-sdk', name: '@she/gateway-sdk', version: '0.1.2' },
]
const versions = new Map(packages.map(item => [item.name, item.version]))
const stagingRoot = join(tmpdir(), `she-public-packages-${process.pid}`)

await rm(outDir, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })
await mkdir(stagingRoot, { recursive: true })
try {
  for (const item of packages) {
    const source = join(root, item.dir)
    const stage = join(stagingRoot, item.name.slice(1).replace('/', '-'))
    await mkdir(stage, { recursive: true })
    const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
    manifest.version = item.version
    if (manifest.dependencies !== undefined) {
      for (const [name, version] of Object.entries(manifest.dependencies)) {
        if (version === 'workspace:*' && versions.has(name)) manifest.dependencies[name] = versions.get(name)
      }
    }
    await writeFile(join(stage, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    await cp(join(source, 'dist'), join(stage, 'dist'), { recursive: true })
    for (const file of ['README.md', 'LICENSE']) {
      await cp(join(root, file), join(stage, file)).catch(() => undefined)
    }
    const npmCache = join(tmpdir(), 'she-npm-cache')
    await execFileAsync('npm', ['pack', '--cache', npmCache, '--pack-destination', outDir], { cwd: stage, encoding: 'utf8' })
  }
  const { stdout } = await execFileAsync('sh', ['-c', `cd "${outDir}" && sha256sum *.tgz | tee SHA256SUMS`], { encoding: 'utf8' })
  process.stdout.write(stdout)
} finally {
  await rm(stagingRoot, { recursive: true, force: true })
}
