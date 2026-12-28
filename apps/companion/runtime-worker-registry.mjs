/** Single source of truth for SHE runtime-worker images, launchers and manifests. */

const QWEN_CODE0_START_SCRIPT = `#!/bin/sh
set -eu
export HOME="\${HOME:-/home/agent}"
export PATH="/usr/local/bin:/home/agent/.local/bin:/usr/bin:/bin"
exec node /opt/she/qwen-code0/qwen-code0-sidecar.mjs
`

const DSH_ACP_START_SCRIPT = `#!/bin/sh
set -eu
export HOME="\${HOME:-/home/agent}"
export PATH="/usr/local/bin:/home/agent/.local/bin:/usr/bin:/bin"
export SHE_DSH_PROFILE="\${SHE_DSH_PROFILE:-acp}"
export SHE_DSH_REQUIRED_PATCH="\${SHE_DSH_REQUIRED_PATCH:-/opt/she/dsh-acp/acp-outbox.cordis.patch.yml}"
export SHE_DSH_EXTRA_PATCH_FILES="\${SHE_DSH_EXTRA_PATCH_FILES:-\${SHE_DSH_PATCH_FILES:-}}"
unset SHE_DSH_PATCH_FILES
if [ "$SHE_DSH_PROFILE" = "acp-minimal" ]; then
  export SHE_DSH_PROFILE=acp
  export SHE_DSH_DEFAULT_MODE="\${SHE_DSH_DEFAULT_MODE:-minimal}"
  export SHE_DSH_MINIMAL_PATCH_PATH="\${SHE_DSH_MINIMAL_PATCH_PATH:-/opt/she/dsh-acp/acp-minimal.cordis.patch.yml}"
fi
exec node /opt/she/dsh-acp/dsh-acp-sidecar.mjs
`

const DSH_ACP_MINIMAL_START_SCRIPT = `#!/bin/sh
set -eu
export HOME="\${HOME:-/home/agent}"
export PATH="/usr/local/bin:/home/agent/.local/bin:/usr/bin:/bin"
export SHE_DSH_PROFILE=acp
export SHE_DSH_DEFAULT_MODE="\${SHE_DSH_DEFAULT_MODE:-minimal}"
export SHE_DSH_REQUIRED_PATCH="\${SHE_DSH_REQUIRED_PATCH:-/opt/she/dsh-acp/acp-outbox.cordis.patch.yml}"
export SHE_DSH_EXTRA_PATCH_FILES="\${SHE_DSH_EXTRA_PATCH_FILES:-\${SHE_DSH_PATCH_FILES:-}}"
unset SHE_DSH_PATCH_FILES
export SHE_DSH_MINIMAL_PATCH_PATH="\${SHE_DSH_MINIMAL_PATCH_PATH:-/opt/she/dsh-acp/acp-minimal.cordis.patch.yml}"
exec node /opt/she/dsh-acp/dsh-acp-sidecar.mjs
`

const KIMI_ACP_START_SCRIPT = `#!/bin/sh
set -eu
export HOME="\${HOME:-/home/agent}"
export PATH="/usr/local/bin:/home/agent/.local/bin:/usr/bin:/bin"
export SHE_KIMI_WORKER_POLICY="\${SHE_KIMI_WORKER_POLICY:-no-subagent}"
exec node /opt/she/kimi-acp/kimi-acp-sidecar.mjs
`

function mcodeStartScript(defaultPolicy) {
  return `#!/bin/sh
set -eu
export HOME="\${HOME:-/home/agent}"
export PATH="/usr/local/bin:/home/agent/.local/bin:/usr/bin:/bin"
export SHE_MCODE_WORKER_POLICY="\${SHE_MCODE_WORKER_POLICY:-${defaultPolicy}}"
exec node /opt/she/mcode-acp/mcode-acp-sidecar.mjs
`
}

const MCODE_ACP_START_SCRIPT = mcodeStartScript('standard')
const MCODE_ACP_NO_SUBAGENT_START_SCRIPT = mcodeStartScript('no-subagent')

const CLAUDE_CODE_START_SCRIPT = `#!/bin/sh
set -eu
export HOME="\${HOME:-/home/agent}"
export PATH="/usr/local/bin:/home/agent/.local/bin:/usr/bin:/bin"
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="\${CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:-1}"
export DISABLE_AUTOUPDATER="\${DISABLE_AUTOUPDATER:-1}"
exec node /opt/she/claude-code/claude-code-sidecar.mjs
`

// Codex's Linux read-only/workspace-write sandbox invokes its bundled
// bubblewrap. SHE runs this sidecar inside an externally sandboxed rootless
// Docker container (read-only rootfs, cap-drop ALL, no-new-privileges, bounded
// mounts and network mode), where nested user namespaces are not permitted.
// Default to Codex's externally-sandboxed full-access mode so commands execute;
// the SHE container remains the OS isolation boundary. Operators running Codex
// on a host that supports its internal bwrap sandbox can override the variable.
const CODEX_ACP_START_SCRIPT = `#!/bin/sh
set -eu
export HOME="\${HOME:-/home/agent}"
export PATH="/usr/local/bin:/home/agent/.local/bin:/usr/bin:/bin"
export NO_BROWSER="\${NO_BROWSER:-1}"
export INITIAL_AGENT_MODE="\${INITIAL_AGENT_MODE:-agent-full-access}"
exec node /opt/she/codex-acp/codex-acp-sidecar.mjs
`

function startFile(name, content) {
  return { name, destination: `/usr/local/bin/${name}`, content, mode: '0755' }
}

function entry(input) {
  const minimal = input.minimal === true
  const supportFiles = input.supportFiles ?? [startFile(input.startScriptName, input.startScript)]
  const spec = {
    runtimeDir: input.runtimeDir,
    sidecarAsset: input.sidecarAsset,
    sidecarDestination: input.sidecarDestination,
    startScriptName: input.startScriptName,
    startScriptDestination: `/usr/local/bin/${input.startScriptName}`,
    startScript: input.startScript,
    ...(supportFiles.length > 1 ? { supportFiles } : {}),
    ...(input.extraAssets === undefined ? {} : { extraAssets: input.extraAssets }),
    runtimeEnvironment: [
      'ENV HOME=/home/agent',
      ...(input.versionEnvName === undefined ? [] : [`ENV ${input.versionEnvName}=${input.recipeVersionExpr ?? '${recipe.version}'}`]),
      ...input.runtimeEnvironment,
    ],
    runtimeChecks: input.runtimeChecks,
  }
  return {
    recipeId: input.recipeId,
    runtimeId: input.runtimeId,
    imageEnvVar: input.imageEnvVar,
    image: input.image,
    builderScript: input.builderScript,
    port: input.port,
    expectedEnv: input.expectedEnv,
    command: [input.startScriptName],
    sidecarCommand: `node ${input.sidecarDestination}`,
    mockKind: input.mockKind,
    ...(input.mockModel === undefined ? {} : { mockModel: input.mockModel }),
    ...(input.skipTeamToolProbe === true ? { skipTeamToolProbe: true } : {}),
    ...(input.skipConcurrencyProbe === true ? { skipConcurrencyProbe: true } : {}),
    ...(input.nativeToolSchema === undefined ? {} : { nativeToolSchema: input.nativeToolSchema }),
    sidecarAsset: input.sidecarAsset,
    assetBuildScript: input.assetBuildScript,
    assetEnv: input.assetEnv,
    minimal,
    spec,
  }
}

export const RUNTIME_WORKER_REGISTRY = [
  entry({
    recipeId: 'qwen-code-0',
    runtimeId: 'qwen-code-0',
    imageEnvVar: 'SHE_QWEN_CODE0_WORKER_IMAGE',
    image: 'she-qwen-code0-worker:0.1.0',
    builderScript: 'scripts/build-qwen-code0-worker-image.sh',
    port: 4102,
    expectedEnv: ['SHE_QWEN_CODE0_BACKEND', 'SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS', 'SHE_QWEN_CODE0_SIDECAR_PORT'],
    mockKind: 'qwen',
    mockModel: { providerId: 'openai', modelId: 'mock' },
    runtimeDir: '/opt/she/qwen-code0',
    sidecarAsset: 'qwen-code0-sidecar.mjs',
    sidecarDestination: '/opt/she/qwen-code0/qwen-code0-sidecar.mjs',
    assetBuildScript: 'scripts/build-qwen-code0-runtime-asset.sh',
    assetEnv: 'SHE_QWEN_CODE0_SIDECAR_ASSET',
    startScriptName: 'she-qwen-code0-start',
    startScript: QWEN_CODE0_START_SCRIPT,
    runtimeEnvironment: [
      'ENV SHE_QWEN_CODE0_BACKEND=acp',
      'ENV SHE_QWEN_CODE0_WORKSPACE=/workspace',
      'ENV SHE_QWEN_CODE0_MAX_CONCURRENT_PROMPTS=2',
      'ENV SHE_QWEN_CODE0_SIDECAR_HOST=0.0.0.0',
      'ENV SHE_QWEN_CODE0_SIDECAR_PORT=4102',
    ],
    runtimeChecks: [
      'test -f /opt/she/qwen-code0/qwen-code0-sidecar.mjs',
      'test -x /usr/local/bin/she-qwen-code0-start',
    ],
  }),
  entry({
    recipeId: 'dsh-acp',
    runtimeId: 'dsh',
    imageEnvVar: 'SHE_DSH_WORKER_IMAGE',
    image: 'she-dsh-acp-worker:0.1.0',
    builderScript: 'scripts/build-dsh-worker-image.sh',
    port: 4103,
    expectedEnv: ['SHE_DSH_VERSION', 'SHE_DSH_DEFAULT_MODE', 'SHE_DSH_MINIMAL_PATCH_PATH'],
    mockKind: 'dsh',
    mockModel: { providerId: 'she-proxy', modelId: 'mock-model' },
    runtimeDir: '/opt/she/dsh-acp',
    sidecarAsset: 'dsh-acp-sidecar.mjs',
    sidecarDestination: '/opt/she/dsh-acp/dsh-acp-sidecar.mjs',
    assetBuildScript: 'scripts/build-dsh-acp-runtime-asset.sh',
    assetEnv: 'SHE_DSH_ACP_SIDECAR_ASSET',
    startScriptName: 'she-dsh-acp-start',
    startScript: DSH_ACP_START_SCRIPT,
    supportFiles: [
      startFile('she-dsh-acp-start', DSH_ACP_START_SCRIPT),
      startFile('she-dsh-acp-minimal-start', DSH_ACP_MINIMAL_START_SCRIPT),
    ],
    extraAssets: [
      { asset: 'acp-minimal.cordis.patch.yml', destination: '/opt/she/dsh-acp/acp-minimal.cordis.patch.yml' },
      { asset: 'acp-outbox.cordis.patch.yml', destination: '/opt/she/dsh-acp/acp-outbox.cordis.patch.yml' },
    ],
    versionEnvName: 'SHE_DSH_VERSION',
    runtimeEnvironment: [
      'ENV SHE_DSH_SIDECAR_HOST=0.0.0.0',
      'ENV SHE_DSH_SIDECAR_PORT=4103',
      'ENV SHE_DSH_WORKSPACE=/workspace',
      'ENV SHE_DSH_MAX_CONCURRENT_PROMPTS=2',
      'ENV SHE_DSH_PROFILE=acp',
      'ENV SHE_DSH_DEFAULT_MODE=standard',
      'ENV SHE_DSH_MINIMAL_PATCH_PATH=/opt/she/dsh-acp/acp-minimal.cordis.patch.yml',
    ],
    runtimeChecks: [
      'test -f /opt/she/dsh-acp/dsh-acp-sidecar.mjs',
      'test -x /usr/local/bin/she-dsh-acp-start',
      'test -x /usr/local/bin/she-dsh-acp-minimal-start',
      'test -f /opt/she/dsh-acp/acp-minimal.cordis.patch.yml',
      'test -f /opt/she/dsh-acp/acp-outbox.cordis.patch.yml',
    ],
  }),
  entry({
    recipeId: 'dsh-acp-minimal',
    runtimeId: 'dsh-acp-minimal',
    imageEnvVar: 'SHE_DSH_MINIMAL_WORKER_IMAGE',
    image: 'she-dsh-acp-minimal-worker:0.1.0',
    builderScript: 'scripts/build-dsh-acp-minimal-worker-image.sh',
    port: 4103,
    expectedEnv: ['SHE_DSH_VERSION', 'SHE_DSH_DEFAULT_MODE', 'SHE_DSH_MINIMAL_PATCH_PATH'],
    mockKind: 'dsh',
    mockModel: { providerId: 'she-proxy', modelId: 'mock-model' },
    runtimeDir: '/opt/she/dsh-acp',
    sidecarAsset: 'dsh-acp-sidecar.mjs',
    sidecarDestination: '/opt/she/dsh-acp/dsh-acp-sidecar.mjs',
    assetBuildScript: 'scripts/build-dsh-acp-runtime-asset.sh',
    assetEnv: 'SHE_DSH_ACP_SIDECAR_ASSET',
    startScriptName: 'she-dsh-acp-minimal-start',
    startScript: DSH_ACP_MINIMAL_START_SCRIPT,
    supportFiles: [
      startFile('she-dsh-acp-start', DSH_ACP_START_SCRIPT),
      startFile('she-dsh-acp-minimal-start', DSH_ACP_MINIMAL_START_SCRIPT),
    ],
    extraAssets: [
      { asset: 'acp-minimal.cordis.patch.yml', destination: '/opt/she/dsh-acp/acp-minimal.cordis.patch.yml' },
      { asset: 'acp-outbox.cordis.patch.yml', destination: '/opt/she/dsh-acp/acp-outbox.cordis.patch.yml' },
    ],
    versionEnvName: 'SHE_DSH_VERSION',
    runtimeEnvironment: [
      'ENV SHE_DSH_SIDECAR_HOST=0.0.0.0',
      'ENV SHE_DSH_SIDECAR_PORT=4103',
      'ENV SHE_DSH_WORKSPACE=/workspace',
      'ENV SHE_DSH_MAX_CONCURRENT_PROMPTS=2',
      'ENV SHE_DSH_PROFILE=acp',
      'ENV SHE_DSH_DEFAULT_MODE=minimal',
      'ENV SHE_DSH_MINIMAL_PATCH_PATH=/opt/she/dsh-acp/acp-minimal.cordis.patch.yml',
    ],
    runtimeChecks: [
      'test -f /opt/she/dsh-acp/dsh-acp-sidecar.mjs',
      'test -x /usr/local/bin/she-dsh-acp-start',
      'test -x /usr/local/bin/she-dsh-acp-minimal-start',
      'test -f /opt/she/dsh-acp/acp-minimal.cordis.patch.yml',
      'test -f /opt/she/dsh-acp/acp-outbox.cordis.patch.yml',
    ],
    minimal: true,
  }),
  entry({
    recipeId: 'kimi-acp-no-subagent',
    runtimeId: 'kimi',
    imageEnvVar: 'SHE_KIMI_WORKER_IMAGE',
    image: 'she-kimi-acp-worker:0.1.0',
    builderScript: 'scripts/build-kimi-worker-image.sh',
    port: 4104,
    expectedEnv: ['SHE_KIMI_VERSION', 'SHE_KIMI_WORKER_POLICY', 'SHE_KIMI_SIDECAR_PORT'],
    mockKind: 'kimi',
    mockModel: { providerId: 'she-proxy', modelId: 'mock-model' },
    nativeToolSchema: { absent: ['Agent', 'AgentSwarm'], present: ['Bash', 'TaskList'] },
    runtimeDir: '/opt/she/kimi-acp',
    sidecarAsset: 'kimi-acp-sidecar.mjs',
    sidecarDestination: '/opt/she/kimi-acp/kimi-acp-sidecar.mjs',
    assetBuildScript: 'scripts/build-kimi-runtime-asset.sh',
    assetEnv: 'SHE_KIMI_ACP_SIDECAR_ASSET',
    startScriptName: 'she-kimi-sidecar-start',
    startScript: KIMI_ACP_START_SCRIPT,
    versionEnvName: 'SHE_KIMI_VERSION',
    runtimeEnvironment: [
      'ENV SHE_KIMI_SIDECAR_HOST=0.0.0.0',
      'ENV SHE_KIMI_SIDECAR_PORT=4104',
      'ENV SHE_KIMI_WORKSPACE=/workspace',
      'ENV SHE_KIMI_MAX_CONCURRENT_PROMPTS=2',
      'ENV SHE_KIMI_WORKER_POLICY=no-subagent',
    ],
    runtimeChecks: [
      'test -f /opt/she/kimi-acp/kimi-acp-sidecar.mjs',
      'test -x /usr/local/bin/she-kimi-sidecar-start',
    ],
  }),
  entry({
    recipeId: 'mcode-acp',
    runtimeId: 'mcode',
    imageEnvVar: 'SHE_MCODE_WORKER_IMAGE',
    image: 'she-mcode-acp-worker:0.1.0',
    builderScript: 'scripts/build-mcode-worker-image.sh',
    port: 4105,
    expectedEnv: ['SHE_MCODE_VERSION', 'SHE_MCODE_WORKER_POLICY', 'SHE_MCODE_SIDECAR_PORT'],
    mockKind: 'mcode',
    mockModel: { providerId: 'custom_provider:she-model-proxy', modelId: 'mock-model' },
    nativeToolSchema: { present: ['task', 'task_append', 'run_code', 'tool_search', 'skill'] },
    runtimeDir: '/opt/she/mcode-acp',
    sidecarAsset: 'mcode-acp-sidecar.mjs',
    sidecarDestination: '/opt/she/mcode-acp/mcode-acp-sidecar.mjs',
    assetBuildScript: 'scripts/build-mcode-runtime-asset.sh',
    assetEnv: 'SHE_MCODE_ACP_SIDECAR_ASSET',
    startScriptName: 'she-mcode-sidecar-start',
    startScript: MCODE_ACP_START_SCRIPT,
    versionEnvName: 'SHE_MCODE_VERSION',
    runtimeEnvironment: [
      'ENV SHE_MCODE_SIDECAR_HOST=0.0.0.0',
      'ENV SHE_MCODE_SIDECAR_PORT=4105',
      'ENV SHE_MCODE_WORKSPACE=/workspace',
      'ENV SHE_MCODE_MAX_CONCURRENT_PROMPTS=2',
      'ENV SHE_MCODE_WORKER_POLICY=standard',
    ],
    runtimeChecks: [
      'test -f /opt/she/mcode-acp/mcode-acp-sidecar.mjs',
      'test -x /usr/local/bin/she-mcode-sidecar-start',
    ],
  }),
  entry({
    recipeId: 'mcode-acp-no-subagent',
    runtimeId: 'mcode-no-subagent',
    imageEnvVar: 'SHE_MCODE_NO_SUBAGENT_WORKER_IMAGE',
    image: 'she-mcode-acp-no-subagent-worker:0.1.0',
    builderScript: 'scripts/build-mcode-no-subagent-worker-image.sh',
    port: 4105,
    expectedEnv: ['SHE_MCODE_VERSION', 'SHE_MCODE_WORKER_POLICY', 'SHE_MCODE_SIDECAR_PORT'],
    mockKind: 'mcode',
    mockModel: { providerId: 'custom_provider:she-model-proxy', modelId: 'mock-model' },
    nativeToolSchema: { absent: ['task', 'task_append'], present: ['run_code', 'tool_search', 'skill'] },
    runtimeDir: '/opt/she/mcode-acp',
    sidecarAsset: 'mcode-acp-sidecar.mjs',
    sidecarDestination: '/opt/she/mcode-acp/mcode-acp-sidecar.mjs',
    assetBuildScript: 'scripts/build-mcode-runtime-asset.sh',
    assetEnv: 'SHE_MCODE_ACP_SIDECAR_ASSET',
    startScriptName: 'she-mcode-no-subagent-sidecar-start',
    startScript: MCODE_ACP_NO_SUBAGENT_START_SCRIPT,
    versionEnvName: 'SHE_MCODE_VERSION',
    runtimeEnvironment: [
      'ENV SHE_MCODE_SIDECAR_HOST=0.0.0.0',
      'ENV SHE_MCODE_SIDECAR_PORT=4105',
      'ENV SHE_MCODE_WORKSPACE=/workspace',
      'ENV SHE_MCODE_MAX_CONCURRENT_PROMPTS=2',
      'ENV SHE_MCODE_WORKER_POLICY=no-subagent',
    ],
    runtimeChecks: [
      'test -f /opt/she/mcode-acp/mcode-acp-sidecar.mjs',
      'test -x /usr/local/bin/she-mcode-no-subagent-sidecar-start',
    ],
  }),
  entry({
    recipeId: 'claude-code-acp',
    runtimeId: 'claude-code',
    imageEnvVar: 'SHE_CLAUDE_CODE_WORKER_IMAGE',
    image: 'she-claude-code-acp-worker:0.1.0',
    builderScript: 'scripts/build-claude-code-worker-image.sh',
    port: 4106,
    expectedEnv: ['SHE_CLAUDE_CODE_VERSION', 'SHE_CLAUDE_CODE_SIDECAR_PORT'],
    mockKind: 'claude',
    mockModel: { providerId: 'acp', modelId: 'mock-model' },
    nativeToolSchema: { present: ['Bash', 'ToolSearch', 'Write'] },
    runtimeDir: '/opt/she/claude-code',
    sidecarAsset: 'claude-code-sidecar.mjs',
    sidecarDestination: '/opt/she/claude-code/claude-code-sidecar.mjs',
    assetBuildScript: 'scripts/build-claude-code-runtime-asset.sh',
    assetEnv: 'SHE_CLAUDE_CODE_SIDECAR_ASSET',
    startScriptName: 'she-claude-code-sidecar-start',
    startScript: CLAUDE_CODE_START_SCRIPT,
    versionEnvName: 'SHE_CLAUDE_CODE_VERSION',
    runtimeEnvironment: [
      'ENV SHE_CLAUDE_CODE_SIDECAR_HOST=0.0.0.0',
      'ENV SHE_CLAUDE_CODE_SIDECAR_PORT=4106',
      'ENV SHE_CLAUDE_CODE_WORKSPACE=/workspace',
      'ENV SHE_CLAUDE_CODE_MAX_CONCURRENT_PROMPTS=2',
      'ENV CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
      'ENV DISABLE_AUTOUPDATER=1',
    ],
    runtimeChecks: [
      'test -f /opt/she/claude-code/claude-code-sidecar.mjs',
      'test -x /usr/local/bin/she-claude-code-sidecar-start',
    ],
  }),
  entry({
    recipeId: 'codex-acp',
    runtimeId: 'codex',
    imageEnvVar: 'SHE_CODEX_WORKER_IMAGE',
    image: 'she-codex-acp-worker:0.1.0',
    builderScript: 'scripts/build-codex-worker-image.sh',
    port: 4107,
    expectedEnv: ['SHE_CODEX_VERSION', 'SHE_CODEX_SIDECAR_PORT'],
    mockKind: 'codex',
    mockModel: { providerId: 'acp', modelId: 'mock-model' },
    nativeToolSchema: { present: ['exec_command', 'write_stdin'] },
    runtimeDir: '/opt/she/codex-acp',
    sidecarAsset: 'codex-acp-sidecar.mjs',
    sidecarDestination: '/opt/she/codex-acp/codex-acp-sidecar.mjs',
    assetBuildScript: 'scripts/build-codex-runtime-asset.sh',
    assetEnv: 'SHE_CODEX_SIDECAR_ASSET',
    startScriptName: 'she-codex-sidecar-start',
    startScript: CODEX_ACP_START_SCRIPT,
    versionEnvName: 'SHE_CODEX_VERSION',
    runtimeEnvironment: [
      'ENV SHE_CODEX_SIDECAR_HOST=0.0.0.0',
      'ENV SHE_CODEX_SIDECAR_PORT=4107',
      'ENV SHE_CODEX_WORKSPACE=/workspace',
      'ENV SHE_CODEX_MAX_CONCURRENT_PROMPTS=2',
      'ENV NO_BROWSER=1',
      'ENV INITIAL_AGENT_MODE=agent-full-access',
    ],
    runtimeChecks: [
      'test -f /opt/she/codex-acp/codex-acp-sidecar.mjs',
      'test -x /usr/local/bin/she-codex-sidecar-start',
    ],
  }),
]

export function runtimeWorkerRegistryEntry(recipeId) {
  return RUNTIME_WORKER_REGISTRY.find(item => item.recipeId === recipeId)
}

/** Return the Dockerfile/launcher spec for a runtime-worker recipe. */
export function runtimeWorkerSpecForRecipe(recipe) {
  if (recipe?.imageBuildMode !== 'runtime-worker') return undefined
  const entry = runtimeWorkerRegistryEntry(recipe.id)
  if (entry === undefined) throw new Error(`runtime-worker image builder is not defined for agent recipe: ${String(recipe.id)}`)
  return {
    ...entry.spec,
    runtimeEnvironment: entry.spec.runtimeEnvironment.map(line => line.replace('${recipe.version}', String(recipe.version))),
  }
}
