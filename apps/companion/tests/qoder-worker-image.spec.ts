import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '../../..')

describe('Qoder worker image build script', () => {
  it('removes the base image node user before creating UID 1000 agent', async () => {
    const script = await readFile(resolve(ROOT, 'scripts/build-qoder-worker-image.sh'), 'utf8')
    const userdel = script.indexOf('(userdel -r node 2>/dev/null || true)')
    const useradd = script.indexOf('useradd --create-home --uid 1000 agent')
    expect(userdel).toBeGreaterThan(-1)
    expect(useradd).toBeGreaterThan(userdel)
  })

  it('uses the configurable npm mirror and preserves launcher positional arguments', async () => {
    const script = await readFile(resolve(ROOT, 'scripts/build-qoder-worker-image.sh'), 'utf8')
    expect(script).toContain('SHE_QODER_NPM_REGISTRY')
    expect(script).toContain('npm install --registry ${NPM_REGISTRY}')
    expect(script).toContain('qoder-bridge.mjs \\$@')
  })

  it('keeps the OpenCode script aligned on the shared node base-image user handling', async () => {
    const script = await readFile(resolve(ROOT, 'scripts/build-opencode-worker-image.sh'), 'utf8')
    expect(script.indexOf('(userdel -r node 2>/dev/null || true)')).toBeGreaterThan(-1)
  })
})
