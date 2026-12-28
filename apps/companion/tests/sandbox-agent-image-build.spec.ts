import { describe, expect, it } from 'vitest'

// @ts-expect-error dependency-free companion ESM helper
import { agentImageBuildLabelMetadata, agentImageDockerfile, agentImageInstallScript, agentImageSmokeShell, agentImageVerifyArgs, runtimeWorkerSidecarAsset, runtimeWorkerSpec, runtimeWorkerSupportFiles, validateAgentImageBuildInput } from '../sandbox-agent-image-build.mjs'
// @ts-expect-error dependency-free companion ESM helper
import { sandboxAgentRecipeCatalog } from '../sandbox-agent-recipes.mjs'

describe('sandbox Agent image build contract', () => {
  it('generates a Dockerfile with reviewed install script, provenance labels and no secrets', () => {
    const input = validateAgentImageBuildInput({
      agentId: 'opencode',
      version: '2.4.2',
      baseImage: 'docker.1panel.live/library/node:24-bookworm',
      tag: 'she-agent-opencode:2.4.2',
    })
    expect(input).toMatchObject({
      agentId: 'opencode',
      version: '2.4.2',
      tag: 'she-agent-opencode:2.4.2',
      noCache: false,
      recipe: { binary: 'opencode', packageName: '@opencode/cli' },
    })
    const dockerfile = agentImageDockerfile(input.recipe, input.baseImage)
    expect(dockerfile).toContain('FROM docker.1panel.live/library/node:24-bookworm')
    expect(dockerfile).toContain('COPY she-agent-install.sh /tmp/she-agent-install.sh')
    expect(dockerfile).toContain('LABEL she.agent.id="opencode"')
    expect(dockerfile).toContain('LABEL she.agent.version="2.4.2"')
    expect(dockerfile).toContain('LABEL she.agent.binary="opencode"')
    expect(dockerfile).toContain('LABEL she.agent.install-prefix="/opt/she/agents/opencode/2.4.2"')
    expect(dockerfile).toContain('LABEL she.agent.model-proxy="managed-config"')
    expect(dockerfile).toContain('LABEL she.agent.build-schema=1')
    expect(dockerfile).not.toContain('sk-')
    expect(dockerfile).not.toContain('she-cap-')
  })

  it('stamps and validates the runtime asset revision label for worker images', () => {
    const input = validateAgentImageBuildInput({
      agentId: 'dsh-acp',
      version: '0.3.0-rc.2',
      baseImage: 'node:24-bookworm',
    })
    const revision = 'a'.repeat(64)
    const dockerfile = agentImageDockerfile(input.recipe, input.baseImage, { assetRevision: revision })
    expect(dockerfile).toContain(`LABEL she.agent.asset-revision="${revision}"`)
    expect(agentImageBuildLabelMetadata(input.recipe, revision)).toMatchObject({ assetRevision: revision })
    expect(() => agentImageDockerfile(input.recipe, input.baseImage, { assetRevision: 'stale' }))
      .toThrow('assetRevision')
  })

  it('verifies with a writable HOME, explicit Agent PATH and a real smoke command', () => {
    const input = validateAgentImageBuildInput({
      agentId: 'opencode',
      version: '2.4.2',
      baseImage: 'node:24-bookworm',
    })
    const shell = agentImageSmokeShell(input.recipe)
    const verify = agentImageVerifyArgs(input.tag, input.recipe)
    expect(shell).toContain('export HOME=/home/agent')
    expect(shell).toContain('export PATH=/usr/local/sbin:/usr/local/bin:')
    expect(shell).toContain('command -v opencode')
    expect(shell).toContain('test -x "/usr/local/bin/opencode"')
    expect(shell).toContain(`'opencode' '--version'`)
    expect(shell).not.toContain('sk-')
    expect(verify).toContain('--tmpfs')
    expect(verify).toContain('/home/agent:rw,exec,nosuid,size=256m')
    expect(verify).toContain('--read-only')
    expect(verify).toContain('--network')
    expect(verify).toContain('none')
    expect(verify.at(-1)).toBe(shell)
  })

  it('builds the dsh ACP runtime-worker image with sidecar launcher and model-proxy-safe environment', () => {
    const input = validateAgentImageBuildInput({
      agentId: 'dsh-acp',
      version: '0.3.0-rc.2',
      baseImage: 'node:24-bookworm',
    })
    const dockerfile = agentImageDockerfile(input.recipe, input.baseImage)
    expect(runtimeWorkerSidecarAsset(input.recipe)).toBe('dsh-acp-sidecar.mjs')
    expect(runtimeWorkerSupportFiles(input.recipe)).toEqual([
      expect.objectContaining({ name: 'she-dsh-acp-start', mode: '0755' }),
      expect.objectContaining({ name: 'she-dsh-acp-minimal-start', mode: '0755' }),
    ])
    expect(runtimeWorkerSpec(input.recipe)?.runtimeChecks).toContain('test -f /opt/she/dsh-acp/dsh-acp-sidecar.mjs')
    expect(dockerfile).toContain('COPY dsh-acp-sidecar.mjs /opt/she/dsh-acp/dsh-acp-sidecar.mjs')
    expect(dockerfile).toContain('COPY she-dsh-acp-start /usr/local/bin/she-dsh-acp-start')
    expect(dockerfile).toContain('COPY she-dsh-acp-minimal-start /usr/local/bin/she-dsh-acp-minimal-start')
    expect(dockerfile).toContain('ENV SHE_DSH_VERSION=0.3.0-rc.2')
    expect(dockerfile).toContain('ENV SHE_DSH_SIDECAR_PORT=4103')
    expect(dockerfile).toContain('ENV SHE_DSH_WORKSPACE=/workspace')
    expect(dockerfile).toContain('ENV SHE_DSH_MAX_CONCURRENT_PROMPTS=2')
    expect(dockerfile).toContain('ENV SHE_DSH_PROFILE=acp')
    expect(dockerfile).toContain('ENV SHE_DSH_DEFAULT_MODE=standard')
    expect(dockerfile).toContain('ENV SHE_DSH_MINIMAL_PATCH_PATH=/opt/she/dsh-acp/acp-minimal.cordis.patch.yml')
    expect(dockerfile).not.toContain('ENV SHE_DSH_PATCH_FILES=')
    expect(dockerfile).toContain('COPY acp-minimal.cordis.patch.yml /opt/she/dsh-acp/acp-minimal.cordis.patch.yml')
    expect(dockerfile).toContain('COPY acp-outbox.cordis.patch.yml /opt/she/dsh-acp/acp-outbox.cordis.patch.yml')
    expect(runtimeWorkerSpec(input.recipe)?.extraAssets).toEqual([
      { asset: 'acp-minimal.cordis.patch.yml', destination: '/opt/she/dsh-acp/acp-minimal.cordis.patch.yml' },
      { asset: 'acp-outbox.cordis.patch.yml', destination: '/opt/she/dsh-acp/acp-outbox.cordis.patch.yml' },
    ])
    expect(dockerfile).not.toContain('sk-')
    const shell = agentImageSmokeShell(input.recipe)
    expect(shell).toContain('test -f /opt/she/dsh-acp/dsh-acp-sidecar.mjs')
    expect(shell).toContain('test -x /usr/local/bin/she-dsh-acp-start')
    expect(shell).toContain('test -x /usr/local/bin/she-dsh-acp-minimal-start')
    expect(shell).toContain('test -f /opt/she/dsh-acp/acp-minimal.cordis.patch.yml')
    expect(shell).toContain('test -f /opt/she/dsh-acp/acp-outbox.cordis.patch.yml')
    const launcher = runtimeWorkerSupportFiles(input.recipe)[0]?.content ?? ''
    expect(launcher).toContain('SHE_DSH_PROFILE:-acp')
    expect(launcher).toContain('"$SHE_DSH_PROFILE" = "acp-minimal"')
    expect(launcher).toContain('export SHE_DSH_PROFILE=acp')
    expect(launcher).toContain('SHE_DSH_DEFAULT_MODE:-minimal')
    expect(launcher).toContain('SHE_DSH_MINIMAL_PATCH_PATH:-/opt/she/dsh-acp/acp-minimal.cordis.patch.yml')
    expect(launcher).toContain('SHE_DSH_REQUIRED_PATCH:-/opt/she/dsh-acp/acp-outbox.cordis.patch.yml')
    const minimalLauncher = runtimeWorkerSupportFiles(input.recipe)[1]?.content ?? ''
    expect(minimalLauncher).toContain('export SHE_DSH_PROFILE=acp')
    expect(minimalLauncher).toContain('SHE_DSH_DEFAULT_MODE:-minimal')
    expect(minimalLauncher).toContain('SHE_DSH_MINIMAL_PATCH_PATH:-/opt/she/dsh-acp/acp-minimal.cordis.patch.yml')
    expect(minimalLauncher).toContain('SHE_DSH_REQUIRED_PATCH:-/opt/she/dsh-acp/acp-outbox.cordis.patch.yml')
  })

  it('builds a dedicated dsh-acp-minimal worker image that always selects the minimal overlay', () => {
    const input = validateAgentImageBuildInput({
      agentId: 'dsh-acp-minimal',
      version: '0.3.0-rc.2',
      baseImage: 'node:24-bookworm',
    })
    const spec = runtimeWorkerSpec(input.recipe)
    const dockerfile = agentImageDockerfile(input.recipe, input.baseImage)
    expect(spec).toMatchObject({
      sidecarAsset: 'dsh-acp-sidecar.mjs',
      startScriptName: 'she-dsh-acp-minimal-start',
      extraAssets: [
        { asset: 'acp-minimal.cordis.patch.yml', destination: '/opt/she/dsh-acp/acp-minimal.cordis.patch.yml' },
        { asset: 'acp-outbox.cordis.patch.yml', destination: '/opt/she/dsh-acp/acp-outbox.cordis.patch.yml' },
      ],
    })
    expect(spec?.runtimeChecks).toEqual(expect.arrayContaining([
      'test -f /opt/she/dsh-acp/dsh-acp-sidecar.mjs',
      'test -x /usr/local/bin/she-dsh-acp-minimal-start',
      'test -f /opt/she/dsh-acp/acp-minimal.cordis.patch.yml',
      'test -f /opt/she/dsh-acp/acp-outbox.cordis.patch.yml',
    ]))
    expect(dockerfile).toContain('COPY dsh-acp-sidecar.mjs /opt/she/dsh-acp/dsh-acp-sidecar.mjs')
    expect(dockerfile).toContain('COPY acp-minimal.cordis.patch.yml /opt/she/dsh-acp/acp-minimal.cordis.patch.yml')
    expect(dockerfile).toContain('COPY acp-outbox.cordis.patch.yml /opt/she/dsh-acp/acp-outbox.cordis.patch.yml')
    expect(dockerfile).toContain('COPY she-dsh-acp-minimal-start /usr/local/bin/she-dsh-acp-minimal-start')
    expect(dockerfile).toContain('ENV SHE_DSH_VERSION=0.3.0-rc.2')
    expect(dockerfile).toContain('ENV SHE_DSH_PROFILE=acp')
    expect(dockerfile).toContain('ENV SHE_DSH_DEFAULT_MODE=minimal')
    expect(dockerfile).toContain('ENV SHE_DSH_MINIMAL_PATCH_PATH=/opt/she/dsh-acp/acp-minimal.cordis.patch.yml')
    expect(dockerfile).not.toContain('ENV SHE_DSH_PATCH_FILES=')
    const minimalLauncher = runtimeWorkerSupportFiles(input.recipe)
      .find(file => file.name === 'she-dsh-acp-minimal-start')?.content ?? ''
    expect(minimalLauncher).toContain('export SHE_DSH_PROFILE=acp')
    expect(minimalLauncher).toContain('SHE_DSH_DEFAULT_MODE:-minimal')
    expect(minimalLauncher).toContain('SHE_DSH_MINIMAL_PATCH_PATH:-/opt/she/dsh-acp/acp-minimal.cordis.patch.yml')
    expect(minimalLauncher).toContain('SHE_DSH_REQUIRED_PATCH:-/opt/she/dsh-acp/acp-outbox.cordis.patch.yml')
    expect(minimalLauncher).toContain('exec node /opt/she/dsh-acp/dsh-acp-sidecar.mjs')
    expect(agentImageInstallScript(input.recipe)).toContain('NPM_CONFIG_ENGINE_STRICT=true npm install')
  })

  it('keeps install-script execution reviewable and npm postinstall explicit', () => {
    const input = validateAgentImageBuildInput({
      agentId: 'kimi-acp-no-subagent',
      version: '2.10.1',
      baseImage: 'node:24-bookworm',
    })
    const script = agentImageInstallScript(input.recipe)
    expect(script).toContain('npm install --help')
    expect(script).toContain('--allow-scripts=@moonshot-ai/kimi-code')
    expect(script).toContain('NPM_CONFIG_ENGINE_STRICT=true npm install')
    expect(script).toContain('@moonshot-ai/kimi-code@2.10.1')
    expect(script).toContain('PREFIX="/opt/she/agents/kimi-acp-no-subagent/2.10.1"')
    expect(script).toContain('ln -sfn "$PREFIX/bin/kimi" "/usr/local/bin/kimi"')
    expect(script).not.toContain('PREFIX=/home/agent')
    expect(script).toContain('command -v kimi')

    const mcode = validateAgentImageBuildInput({
      agentId: 'mcode-acp',
      version: '0.8.8',
      baseImage: 'node:24-bookworm',
    })
    const mcodeScript = agentImageInstallScript(mcode.recipe)
    expect(mcodeScript).toContain('--allow-scripts=@minimax-ai/code,better-sqlite3')
    expect(mcodeScript).toContain('NPM_CONFIG_ENGINE_STRICT=true npm install')
    expect(mcodeScript).toContain('@minimax-ai/code@0.8.8')
    expect(mcodeScript).toContain('PREFIX="/opt/she/agents/mcode-acp/0.8.8"')
    expect(mcodeScript).toContain('ln -sfn "$PREFIX/bin/mcode" "/usr/local/bin/mcode"')
    expect(mcodeScript).toContain('command -v mcode')
  })

  it('builds the Qwen Code 0 runtime-worker image with ACP sidecar launcher and provenance labels', () => {
    const input = validateAgentImageBuildInput({
      agentId: 'qwen-code-0',
      version: '0.29.5',
      baseImage: 'node:24-bookworm',
    })
    const dockerfile = agentImageDockerfile(input.recipe, input.baseImage)
    expect(runtimeWorkerSidecarAsset(input.recipe)).toBe('qwen-code0-sidecar.mjs')
    expect(runtimeWorkerSupportFiles(input.recipe)).toEqual([
      expect.objectContaining({ name: 'she-qwen-code0-start', mode: '0755' }),
    ])
    expect(runtimeWorkerSpec(input.recipe)?.runtimeChecks).toContain('test -f /opt/she/qwen-code0/qwen-code0-sidecar.mjs')
    expect(dockerfile).toContain('COPY qwen-code0-sidecar.mjs /opt/she/qwen-code0/qwen-code0-sidecar.mjs')
    expect(dockerfile).toContain('COPY she-qwen-code0-start /usr/local/bin/she-qwen-code0-start')
    expect(dockerfile).toContain('LABEL she.agent.id="qwen-code-0"')
    expect(dockerfile).toContain('LABEL she.agent.version="0.29.5"')
    expect(dockerfile).toContain('LABEL she.agent.runtime="qwen-code-0"')
    expect(dockerfile).toContain('ENV SHE_QWEN_CODE0_BACKEND=acp')
    expect(dockerfile).toContain('ENV SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS=2')
    expect(dockerfile).toContain('ENV SHE_QWEN_CODE0_SIDECAR_PORT=4102')
    expect(dockerfile).not.toContain('qwen serve --no-web')
    expect(dockerfile).not.toContain('USER agent')
    expect(dockerfile).not.toContain('sk-')
    const shell = agentImageSmokeShell(input.recipe)
    expect(shell).toContain('test -f /opt/she/qwen-code0/qwen-code0-sidecar.mjs')
    expect(shell).toContain('test -x /usr/local/bin/she-qwen-code0-start')
    const verify = agentImageVerifyArgs(input.tag, input.recipe)
    expect(verify).toContain('type=tmpfs,destination=/home/agent,tmpfs-mode=1777,tmpfs-size=268435456')
    expect(verify).not.toContain('/home/agent:rw,exec,nosuid,size=256m')
    expect(dockerfile).toContain('WORKDIR /workspace')
    expect(dockerfile).not.toContain('USER agent')
  })

  it('builds the Kimi no-subagent worker image with official tools policy wiring', () => {
    const input = validateAgentImageBuildInput({
      agentId: 'kimi-acp-no-subagent',
      version: '2.10.1',
      baseImage: 'node:24-bookworm',
    })
    expect(runtimeWorkerSidecarAsset(input.recipe)).toBe('kimi-acp-sidecar.mjs')
    expect(runtimeWorkerSpec(input.recipe)?.runtimeChecks).toContain('test -f /opt/she/kimi-acp/kimi-acp-sidecar.mjs')
    const dockerfile = agentImageDockerfile(input.recipe, input.baseImage)
    expect(dockerfile).toContain('COPY kimi-acp-sidecar.mjs /opt/she/kimi-acp/kimi-acp-sidecar.mjs')
    expect(dockerfile).toContain('COPY she-kimi-sidecar-start /usr/local/bin/she-kimi-sidecar-start')
    expect(dockerfile).not.toContain('she-kimi-sidecar-minimal-start')
    expect(dockerfile).toContain('ENV SHE_KIMI_VERSION=2.10.1')
    expect(dockerfile).toContain('ENV SHE_KIMI_SIDECAR_PORT=4104')
    expect(dockerfile).toContain('ENV SHE_KIMI_MAX_CONCURRENT_PROMPTS=2')
    expect(dockerfile).toContain('ENV SHE_KIMI_WORKER_POLICY=no-subagent')
    expect(dockerfile).not.toContain('SHE_KIMI_AGENT_PRESET')
    expect(dockerfile).not.toContain('USER agent')
    const launcher = runtimeWorkerSupportFiles(input.recipe)
      .find(file => file.name === 'she-kimi-sidecar-start')?.content ?? ''
    expect(launcher).toContain('SHE_KIMI_WORKER_POLICY:-no-subagent')
    expect(launcher).toContain('exec node /opt/she/kimi-acp/kimi-acp-sidecar.mjs')
  })

  it('builds an MCode ACP runtime-worker image with explicit native install-script approval', () => {
    const input = validateAgentImageBuildInput({
      agentId: 'mcode-acp',
      version: '0.8.8',
      baseImage: 'node:24-bookworm',
    })
    expect(runtimeWorkerSidecarAsset(input.recipe)).toBe('mcode-acp-sidecar.mjs')
    expect(runtimeWorkerSpec(input.recipe)?.runtimeChecks).toContain('test -f /opt/she/mcode-acp/mcode-acp-sidecar.mjs')
    const dockerfile = agentImageDockerfile(input.recipe, input.baseImage)
    expect(dockerfile).toContain('COPY mcode-acp-sidecar.mjs /opt/she/mcode-acp/mcode-acp-sidecar.mjs')
    expect(dockerfile).toContain('COPY she-mcode-sidecar-start /usr/local/bin/she-mcode-sidecar-start')
    expect(dockerfile).toContain('ENV SHE_MCODE_VERSION=0.8.8')
    expect(dockerfile).toContain('ENV SHE_MCODE_SIDECAR_PORT=4105')
    expect(dockerfile).toContain('ENV SHE_MCODE_MAX_CONCURRENT_PROMPTS=2')
    expect(dockerfile).toContain('ENV SHE_MCODE_WORKER_POLICY=standard')
    expect(dockerfile).not.toContain('USER agent')
    const launcher = runtimeWorkerSupportFiles(input.recipe)
      .find(file => file.name === 'she-mcode-sidecar-start')?.content ?? ''
    expect(launcher).toContain('SHE_MCODE_WORKER_POLICY:-standard')
    expect(launcher).toContain('exec node /opt/she/mcode-acp/mcode-acp-sidecar.mjs')
    expect(dockerfile).not.toContain('SHE_MCODE_AGENT_PRESET')
  })

  it('builds the verified MCode no-subagent worker image with delegation policy wiring', () => {
    const input = validateAgentImageBuildInput({
      agentId: 'mcode-acp-no-subagent',
      version: '0.8.8',
      baseImage: 'node:24-bookworm',
    })
    expect(runtimeWorkerSidecarAsset(input.recipe)).toBe('mcode-acp-sidecar.mjs')
    expect(runtimeWorkerSpec(input.recipe)?.runtimeChecks).toEqual(expect.arrayContaining([
      'test -f /opt/she/mcode-acp/mcode-acp-sidecar.mjs',
      'test -x /usr/local/bin/she-mcode-no-subagent-sidecar-start',
    ]))
    const dockerfile = agentImageDockerfile(input.recipe, input.baseImage)
    expect(dockerfile).toContain('COPY mcode-acp-sidecar.mjs /opt/she/mcode-acp/mcode-acp-sidecar.mjs')
    expect(dockerfile).toContain('COPY she-mcode-no-subagent-sidecar-start /usr/local/bin/she-mcode-no-subagent-sidecar-start')
    expect(dockerfile).toContain('ENV SHE_MCODE_VERSION=0.8.8')
    expect(dockerfile).toContain('ENV SHE_MCODE_SIDECAR_PORT=4105')
    expect(dockerfile).toContain('ENV SHE_MCODE_MAX_CONCURRENT_PROMPTS=2')
    expect(dockerfile).toContain('ENV SHE_MCODE_WORKER_POLICY=no-subagent')
    expect(dockerfile).not.toContain('USER agent')
    const launcher = runtimeWorkerSupportFiles(input.recipe)
      .find(file => file.name === 'she-mcode-no-subagent-sidecar-start')?.content ?? ''
    expect(launcher).toContain('SHE_MCODE_WORKER_POLICY:-no-subagent')
    expect(launcher).toContain('exec node /opt/she/mcode-acp/mcode-acp-sidecar.mjs')
    const script = agentImageInstallScript(input.recipe)
    expect(script).toContain('--allow-scripts=@minimax-ai/code,better-sqlite3')
    expect(script).toContain('@minimax-ai/code@0.8.8')
  })

  it('builds the Claude Code ACP runtime-worker image with Anthropic Messages nonessential-traffic guards', () => {
    const input = validateAgentImageBuildInput({
      agentId: 'claude-code-acp',
      version: '0.118.1',
      baseImage: 'node:24-bookworm',
    })
    expect(runtimeWorkerSidecarAsset(input.recipe)).toBe('claude-code-sidecar.mjs')
    expect(runtimeWorkerSpec(input.recipe)?.runtimeChecks).toEqual(expect.arrayContaining([
      'test -f /opt/she/claude-code/claude-code-sidecar.mjs',
      'test -x /usr/local/bin/she-claude-code-sidecar-start',
    ]))
    const dockerfile = agentImageDockerfile(input.recipe, input.baseImage)
    expect(dockerfile).toContain('COPY claude-code-sidecar.mjs /opt/she/claude-code/claude-code-sidecar.mjs')
    expect(dockerfile).toContain('COPY she-claude-code-sidecar-start /usr/local/bin/she-claude-code-sidecar-start')
    expect(dockerfile).toContain('ENV SHE_CLAUDE_CODE_VERSION=0.118.1')
    expect(dockerfile).toContain('ENV SHE_CLAUDE_CODE_SIDECAR_PORT=4106')
    expect(dockerfile).toContain('ENV SHE_CLAUDE_CODE_MAX_CONCURRENT_PROMPTS=2')
    expect(dockerfile).toContain('ENV CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1')
    expect(dockerfile).toContain('ENV DISABLE_AUTOUPDATER=1')
    expect(dockerfile).not.toContain('USER agent')
    const launcher = runtimeWorkerSupportFiles(input.recipe)
      .find(file => file.name === 'she-claude-code-sidecar-start')?.content ?? ''
    expect(launcher).toContain('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:-1')
    expect(launcher).toContain('exec node /opt/she/claude-code/claude-code-sidecar.mjs')
    const script = agentImageInstallScript(input.recipe)
    expect(script).toContain('@agentclientprotocol/claude-agent-acp@0.118.1')
    expect(script).toContain('NPM_CONFIG_ENGINE_STRICT=true npm install')
  })

  it('builds the OpenAI Codex ACP runtime-worker image with the pinned codex-acp bridge', () => {
    const input = validateAgentImageBuildInput({
      agentId: 'codex-acp',
      version: '2.16.1',
      baseImage: 'node:24-bookworm',
    })
    expect(runtimeWorkerSidecarAsset(input.recipe)).toBe('codex-acp-sidecar.mjs')
    expect(runtimeWorkerSpec(input.recipe)?.runtimeChecks).toEqual(expect.arrayContaining([
      'test -f /opt/she/codex-acp/codex-acp-sidecar.mjs',
      'test -x /usr/local/bin/she-codex-sidecar-start',
    ]))
    const dockerfile = agentImageDockerfile(input.recipe, input.baseImage)
    expect(dockerfile).toContain('COPY codex-acp-sidecar.mjs /opt/she/codex-acp/codex-acp-sidecar.mjs')
    expect(dockerfile).toContain('COPY she-codex-sidecar-start /usr/local/bin/she-codex-sidecar-start')
    expect(dockerfile).toContain('ENV SHE_CODEX_VERSION=2.16.1')
    expect(dockerfile).toContain('ENV SHE_CODEX_SIDECAR_PORT=4107')
    expect(dockerfile).toContain('ENV SHE_CODEX_MAX_CONCURRENT_PROMPTS=2')
    expect(dockerfile).toContain('ENV INITIAL_AGENT_MODE=agent-full-access')
    expect(dockerfile).not.toContain('USER agent')
    const launcher = runtimeWorkerSupportFiles(input.recipe)
      .find(file => file.name === 'she-codex-sidecar-start')?.content ?? ''
    expect(launcher).toContain('NO_BROWSER')
    expect(launcher).toContain('INITIAL_AGENT_MODE:-agent-full-access')
    expect(launcher).toContain('exec node /opt/she/codex-acp/codex-acp-sidecar.mjs')
    const script = agentImageInstallScript(input.recipe)
    expect(script).toContain('@agentclientprotocol/codex-acp@2.16.1')
    expect(script).toContain('NPM_CONFIG_ENGINE_STRICT=true npm install')
  })

  it('declares network and model-proxy limitations for Hermes and ZCode', () => {
    const catalog = sandboxAgentRecipeCatalog()
    const hermes = catalog.find((item: { id: string }) => item.id === 'hermes')
    const zcode = catalog.find((item: { id: string }) => item.id === 'zcode')
    expect(hermes).toMatchObject({
      modelProxySupport: { mode: 'unsupported' },
      smoke: { command: ['hermes', '--version'] },
    })
    expect(hermes.imageBuildNetwork.join(' ')).toContain('GitHub')
    expect(hermes.imageBuildWarning).toContain('egress sandbox')
    expect(zcode).toMatchObject({
      runtimeStatus: 'bridge-only',
      modelProxySupport: { mode: 'unsupported' },
    })
  })

  it('rejects invalid versions, base images and tags', () => {
    expect(() => validateAgentImageBuildInput({ agentId: 'opencode', version: 'bad version', baseImage: 'node:24' })).toThrow('version')
    expect(() => validateAgentImageBuildInput({ agentId: 'opencode', version: '2.4.2', baseImage: 'node:24\nRUN evil' })).toThrow('baseImage')
    expect(() => validateAgentImageBuildInput({ agentId: 'opencode', version: '2.4.2', baseImage: 'node:24', tag: 'bad tag' })).toThrow('tag')
  })
})

describe('dsh install script engine guard', () => {
  it('enables npm engine-strict for dsh 0.3.0 recipes', () => {
    const input = validateAgentImageBuildInput({
      agentId: 'dsh-acp',
      version: '0.3.0-rc.2',
      baseImage: 'node:24-bookworm',
    })
    const script = agentImageInstallScript(input.recipe)
    expect(script).toContain('NPM_CONFIG_ENGINE_STRICT=true npm install')
    expect(script).toContain('@deepseek-ai/dsh@0.3.0-rc.2')
    expect(script).not.toContain('dsh-web-service')
  })
})
