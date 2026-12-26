import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '../../..')

const REQUIRED_IMAGE_SCRIPTS = [
  'opencode:worker-image',
  'qwen0:worker-image',
  'dsh:worker-image',
  'dsh-acp-minimal:worker-image',
  'kimi:worker-image',
  'mcode:worker-image',
  'mcode:worker-image:no-subagent',
  'claude-code:worker-image',
  'codex:worker-image',
  'qoder:worker-image',
]

describe('Nightly Docker E2E workflow', () => {
  it('builds every runtime worker image exercised by the sidecar smoke', async () => {
    const workflow = await readFile(resolve(ROOT, '.github/workflows/nightly-docker-e2e.yml'), 'utf8')
    for (const script of REQUIRED_IMAGE_SCRIPTS) {
      expect(workflow).toContain(`pnpm ${script}`)
      expect(script).not.toContain('__')
    }
  })

  it('has package scripts for every nightly worker build command', async () => {
    const pkg = JSON.parse(await readFile(resolve(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    for (const script of REQUIRED_IMAGE_SCRIPTS) {
      expect(pkg.scripts[script], `missing package script ${script}`).toBeTypeOf('string')
      expect(pkg.scripts[script]).toContain('scripts/build-')
    }
  })
})
