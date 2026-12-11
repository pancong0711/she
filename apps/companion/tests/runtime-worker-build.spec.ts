import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free release helper
import { writeRuntimeWorkerBuildContext } from '../../../scripts/build-runtime-worker-image.mjs'
// @ts-expect-error dependency-free companion ESM helper
import { agentImageDockerfile, validateAgentImageBuildInput } from '../sandbox-agent-image-build.mjs'

const cleanup: string[] = []
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function createContext(agentId: string, version: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `she-${agentId}-test-worker.`))
  cleanup.push(dir)
  await writeRuntimeWorkerBuildContext({
    agentId,
    version,
    baseImage: 'node:24-bookworm',
    tag: `test-${agentId}:${version}`,
    contextDir: dir,
  })
  return dir
}

describe('standalone runtime-worker build helper', () => {
  it('uses the canonical dsh ACP paths and launcher from Companion recipes', async () => {
    const dir = await createContext('dsh-acp', '0.2.2-rc.5')
    const dockerfile = await readFile(join(dir, 'Dockerfile'), 'utf8')
    const launcher = await readFile(join(dir, 'she-dsh-acp-start'), 'utf8')
    const expected = agentImageDockerfile(validateAgentImageBuildInput({
      agentId: 'dsh-acp', version: '0.2.2-rc.5', baseImage: 'node:24-bookworm',
    }).recipe, 'node:24-bookworm')
    expect(dockerfile).toBe(expected)
    expect(launcher).toContain('exec node /opt/she/dsh-acp/dsh-acp-sidecar.mjs')
    expect(dockerfile).toContain('ENV SHE_DSH_MAX_CONCURRENT_PROMPTS=2')
    expect(dockerfile).not.toContain('/opt/she/dsh/dsh-sidecar.mjs')
  })

  it('uses the canonical Qwen Code 0 paths and launcher from Companion recipes', async () => {
    const dir = await createContext('qwen-code-0', '0.29.5')
    const dockerfile = await readFile(join(dir, 'Dockerfile'), 'utf8')
    const launcher = await readFile(join(dir, 'she-qwen-code0-start'), 'utf8')
    expect(launcher).toContain('exec node /opt/she/qwen-code0/qwen-code0-sidecar.mjs')
    expect(dockerfile).toContain('ENV SHE_QWEN_CODE0_BACKEND=acp')
    expect(dockerfile).toContain('ENV SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS=2')
    expect(dockerfile).not.toContain('USER agent')
  })

  it('rejects non runtime-worker recipes and supports registry override', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-opencode-test-worker.'))
    cleanup.push(dir)
    await expect(writeRuntimeWorkerBuildContext({
      agentId: 'opencode',
      version: '2.4.2',
      baseImage: 'node:24-bookworm',
      tag: 'test-opencode:2.4.2',
      contextDir: dir,
    })).rejects.toThrow('not a runtime-worker recipe')

    const qwenDir = await mkdtemp(join(tmpdir(), 'she-qwen-registry-test-worker.'))
    cleanup.push(qwenDir)
    await writeRuntimeWorkerBuildContext({
      agentId: 'qwen-code-0',
      version: '0.29.5',
      baseImage: 'node:24-bookworm',
      tag: 'test-qwen:0.29.5',
      npmRegistry: 'https://registry.example.test/',
      contextDir: qwenDir,
    })
    const dockerfile = await readFile(join(qwenDir, 'Dockerfile'), 'utf8')
    expect(dockerfile).toContain('ENV NPM_CONFIG_REGISTRY=https://registry.example.test/')
  })
})
