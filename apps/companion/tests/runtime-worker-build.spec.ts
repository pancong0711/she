import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free release helper
import { writeRuntimeWorkerBuildContext } from '../../../scripts/build-runtime-worker-image.mjs'
// @ts-expect-error dependency-free companion ESM helper
import { agentImageDockerfile, validateAgentImageBuildInput } from '../sandbox-agent-image-build.mjs'
// @ts-expect-error dependency-free companion ESM helper
import { runtimeWorkerAssetRevision } from '../runtime-worker-asset-files.mjs'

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
  it('changes the asset revision when the embedded sidecar bytes change', async () => {
    const validated = validateAgentImageBuildInput({
      agentId: 'qwen-code-0', version: '0.29.5', baseImage: 'node:24-bookworm',
    })
    const dir = await mkdtemp(join(tmpdir(), 'she-asset-revision-'))
    cleanup.push(dir)
    const sidecar = join(dir, 'sidecar.mjs')
    await writeFile(sidecar, '// revision one\n')
    const first = runtimeWorkerAssetRevision(validated.recipe, { sidecarPath: sidecar })
    await writeFile(sidecar, '// revision two\n')
    const second = runtimeWorkerAssetRevision(validated.recipe, { sidecarPath: sidecar })
    expect(first).toMatch(/^[a-f0-9]{64}$/)
    expect(second).toMatch(/^[a-f0-9]{64}$/)
    expect(second).not.toBe(first)
  })

  it('uses the canonical dsh ACP paths and launchers from Companion recipes', async () => {
    const dir = await createContext('dsh-acp', '0.3.0-rc.2')
    const dockerfile = await readFile(join(dir, 'Dockerfile'), 'utf8')
    const launcher = await readFile(join(dir, 'she-dsh-acp-start'), 'utf8')
    const minimalLauncher = await readFile(join(dir, 'she-dsh-acp-minimal-start'), 'utf8')
    const overlay = await readFile(join(dir, 'acp-minimal.cordis.patch.yml'), 'utf8')
    const outboxOverlay = await readFile(join(dir, 'acp-outbox.cordis.patch.yml'), 'utf8')
    const validated = validateAgentImageBuildInput({
      agentId: 'dsh-acp', version: '0.3.0-rc.2', baseImage: 'node:24-bookworm',
    })
    const assetRevision = runtimeWorkerAssetRevision(validated.recipe)
    expect(assetRevision).toMatch(/^[a-f0-9]{64}$/)
    const expected = agentImageDockerfile(validated.recipe, 'node:24-bookworm', { assetRevision })
    expect(dockerfile).toBe(expected)
    expect(dockerfile).toContain(`LABEL she.agent.asset-revision="${assetRevision}"`)
    expect(launcher).toContain('exec node /opt/she/dsh-acp/dsh-acp-sidecar.mjs')
    expect(minimalLauncher).toContain('export SHE_DSH_PROFILE=acp')
    expect(minimalLauncher).toContain('acp-minimal.cordis.patch.yml')
    expect(minimalLauncher).toContain('SHE_DSH_REQUIRED_PATCH:-/opt/she/dsh-acp/acp-outbox.cordis.patch.yml')
    expect(minimalLauncher).toContain('exec node /opt/she/dsh-acp/dsh-acp-sidecar.mjs')
    expect(overlay).toContain('SHE acp-minimal overlay')
    expect(outboxOverlay).toContain('additionalWritableRoots')
    expect(outboxOverlay).toContain('/outbox')
    expect(outboxOverlay).toContain('/shared')
    expect(dockerfile).toContain('/shared')
    expect(dockerfile).toContain('ENV SHE_DSH_MAX_CONCURRENT_PROMPTS=2')
    expect(dockerfile).not.toContain('/opt/she/dsh/dsh-sidecar.mjs')
  })

  it('builds the dsh-acp-minimal worker context with both launchers and the overlay', async () => {
    const dir = await createContext('dsh-acp-minimal', '0.3.0-rc.2')
    const dockerfile = await readFile(join(dir, 'Dockerfile'), 'utf8')
    const launcher = await readFile(join(dir, 'she-dsh-acp-minimal-start'), 'utf8')
    const overlay = await readFile(join(dir, 'acp-minimal.cordis.patch.yml'), 'utf8')
    const outboxOverlay = await readFile(join(dir, 'acp-outbox.cordis.patch.yml'), 'utf8')
    expect(dockerfile).toContain('COPY dsh-acp-sidecar.mjs /opt/she/dsh-acp/dsh-acp-sidecar.mjs')
    expect(dockerfile).toContain('COPY she-dsh-acp-minimal-start /usr/local/bin/she-dsh-acp-minimal-start')
    expect(dockerfile).toContain('COPY acp-minimal.cordis.patch.yml /opt/she/dsh-acp/acp-minimal.cordis.patch.yml')
    expect(dockerfile).toContain('COPY acp-outbox.cordis.patch.yml /opt/she/dsh-acp/acp-outbox.cordis.patch.yml')
    expect(dockerfile).toContain('ENV SHE_DSH_VERSION=0.3.0-rc.2')
    expect(launcher).toContain('exec node /opt/she/dsh-acp/dsh-acp-sidecar.mjs')
    expect(launcher).toContain('SHE_DSH_REQUIRED_PATCH:-/opt/she/dsh-acp/acp-outbox.cordis.patch.yml')
    expect(overlay).toContain('SHE acp-minimal overlay')
    expect(outboxOverlay).toContain('/outbox')
    expect(outboxOverlay).toContain('/shared')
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

  it('builds the MCode no-subagent runtime-worker context with its dedicated launcher', async () => {
    const dir = await createContext('mcode-acp-no-subagent', '0.8.8')
    const dockerfile = await readFile(join(dir, 'Dockerfile'), 'utf8')
    const launcher = await readFile(join(dir, 'she-mcode-no-subagent-sidecar-start'), 'utf8')
    expect(dockerfile).toContain('COPY mcode-acp-sidecar.mjs /opt/she/mcode-acp/mcode-acp-sidecar.mjs')
    expect(dockerfile).toContain('ENV SHE_MCODE_WORKER_POLICY=no-subagent')
    expect(dockerfile).toContain('ENV SHE_MCODE_VERSION=0.8.8')
    expect(launcher).toContain('SHE_MCODE_WORKER_POLICY:-no-subagent')
    expect(launcher).toContain('exec node /opt/she/mcode-acp/mcode-acp-sidecar.mjs')
  })

  it('builds the Claude Code ACP runtime-worker context with its dedicated launcher', async () => {
    const dir = await createContext('claude-code-acp', '0.118.1')
    const dockerfile = await readFile(join(dir, 'Dockerfile'), 'utf8')
    const launcher = await readFile(join(dir, 'she-claude-code-sidecar-start'), 'utf8')
    expect(dockerfile).toContain('COPY claude-code-sidecar.mjs /opt/she/claude-code/claude-code-sidecar.mjs')
    expect(dockerfile).toContain('ENV SHE_CLAUDE_CODE_VERSION=0.118.1')
    expect(dockerfile).toContain('ENV SHE_CLAUDE_CODE_SIDECAR_PORT=4106')
    expect(dockerfile).toContain('ENV CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1')
    expect(dockerfile).toContain('ENV DISABLE_AUTOUPDATER=1')
    expect(launcher).toContain('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:-1')
    expect(launcher).toContain('exec node /opt/she/claude-code/claude-code-sidecar.mjs')
  })

  it('builds the OpenAI Codex ACP runtime-worker context with its dedicated launcher', async () => {
    const dir = await createContext('codex-acp', '2.16.1')
    const dockerfile = await readFile(join(dir, 'Dockerfile'), 'utf8')
    const launcher = await readFile(join(dir, 'she-codex-sidecar-start'), 'utf8')
    expect(dockerfile).toContain('COPY codex-acp-sidecar.mjs /opt/she/codex-acp/codex-acp-sidecar.mjs')
    expect(dockerfile).toContain('ENV SHE_CODEX_VERSION=2.16.1')
    expect(dockerfile).toContain('ENV SHE_CODEX_SIDECAR_PORT=4107')
    expect(dockerfile).toContain('ENV SHE_CODEX_MAX_CONCURRENT_PROMPTS=2')
    expect(dockerfile).toContain('ENV NO_BROWSER=1')
    expect(dockerfile).toContain('ENV INITIAL_AGENT_MODE=agent-full-access')
    expect(launcher).toContain('NO_BROWSER')
    expect(launcher).toContain('INITIAL_AGENT_MODE:-agent-full-access')
    expect(launcher).toContain('exec node /opt/she/codex-acp/codex-acp-sidecar.mjs')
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
