/** Deterministic Dockerfile and verification command generation for preinstalled Agent images. */

import { sandboxAgentRecipeWithVersion } from './sandbox-agent-recipes.mjs'

export const AGENT_IMAGE_BUILD_SCHEMA = 1

const QWEN_CODE0_START_SCRIPT = `#!/bin/sh
set -eu
export HOME="\${HOME:-/home/agent}"
export PATH="/usr/local/bin:/home/agent/.local/bin:/usr/bin:/bin"
exec node /opt/she/qwen-code0/qwen-code0-sidecar.mjs
`

// SHE_DSH_PROFILE selects the SHE variant. `acp-minimal` is a launcher alias
// for the shipped `acp` profile whose default session composition is minimal:
// dsh does not auto-initialize arbitrary profile names from the acp template
// (they would start from dsh-base only and mount no ACP server), so the
// minimal face is an overlay patch routed per session by the sidecar.
const DSH_ACP_START_SCRIPT = `#!/bin/sh
set -eu
export HOME="\${HOME:-/home/agent}"
export PATH="/usr/local/bin:/home/agent/.local/bin:/usr/bin:/bin"
export SHE_DSH_PROFILE="\${SHE_DSH_PROFILE:-acp}"
if [ "$SHE_DSH_PROFILE" = "acp-minimal" ]; then
  export SHE_DSH_PROFILE=acp
  export SHE_DSH_DEFAULT_MODE="\${SHE_DSH_DEFAULT_MODE:-minimal}"
  export SHE_DSH_MINIMAL_PATCH_PATH="\${SHE_DSH_MINIMAL_PATCH_PATH:-/opt/she/dsh-acp/acp-minimal.cordis.patch.yml}"
fi
exec node /opt/she/dsh-acp/dsh-acp-sidecar.mjs
`

// Dedicated entrypoint for the `dsh-acp-minimal` recipe. It selects the
// shipped `acp` profile and defaults new sessions to the minimal overlay while
// the sidecar still supports per-session standard/minimal routing.
const DSH_ACP_MINIMAL_START_SCRIPT = `#!/bin/sh
set -eu
export HOME="\${HOME:-/home/agent}"
export PATH="/usr/local/bin:/home/agent/.local/bin:/usr/bin:/bin"
export SHE_DSH_PROFILE=acp
export SHE_DSH_DEFAULT_MODE="\${SHE_DSH_DEFAULT_MODE:-minimal}"
export SHE_DSH_MINIMAL_PATCH_PATH="\${SHE_DSH_MINIMAL_PATCH_PATH:-/opt/she/dsh-acp/acp-minimal.cordis.patch.yml}"
exec node /opt/she/dsh-acp/dsh-acp-sidecar.mjs
`

/**
 * Runtime-worker recipes are not plain npm package installs: the image must
 * contain the reviewed SHE runtime sidecar next to the upstream daemon.
 */
export function runtimeWorkerSpec(recipe) {
  if (recipe?.imageBuildMode !== 'runtime-worker') return undefined
  if (recipe.id === 'qwen-code-0') {
    return {
      runtimeDir: '/opt/she/qwen-code0',
      sidecarAsset: 'qwen-code0-sidecar.mjs',
      sidecarDestination: '/opt/she/qwen-code0/qwen-code0-sidecar.mjs',
      startScriptName: 'she-qwen-code0-start',
      startScriptDestination: '/usr/local/bin/she-qwen-code0-start',
      startScript: QWEN_CODE0_START_SCRIPT,
      runtimeEnvironment: [
        'ENV HOME=/home/agent',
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
    }
  }
  if (recipe.id === 'dsh-acp' || recipe.id === 'dsh-acp-minimal') {
    const minimal = recipe.id === 'dsh-acp-minimal'
    const supportFiles = [
      {
        name: 'she-dsh-acp-start',
        destination: '/usr/local/bin/she-dsh-acp-start',
        content: DSH_ACP_START_SCRIPT,
        mode: '0755',
      },
      {
        name: 'she-dsh-acp-minimal-start',
        destination: '/usr/local/bin/she-dsh-acp-minimal-start',
        content: DSH_ACP_MINIMAL_START_SCRIPT,
        mode: '0755',
      },
    ]
    return {
      runtimeDir: '/opt/she/dsh-acp',
      sidecarAsset: 'dsh-acp-sidecar.mjs',
      sidecarDestination: '/opt/she/dsh-acp/dsh-acp-sidecar.mjs',
      startScriptName: minimal ? 'she-dsh-acp-minimal-start' : 'she-dsh-acp-start',
      startScriptDestination: minimal
        ? '/usr/local/bin/she-dsh-acp-minimal-start'
        : '/usr/local/bin/she-dsh-acp-start',
      startScript: minimal ? DSH_ACP_MINIMAL_START_SCRIPT : DSH_ACP_START_SCRIPT,
      supportFiles,
      extraAssets: [{ asset: 'acp-minimal.cordis.patch.yml', destination: '/opt/she/dsh-acp/acp-minimal.cordis.patch.yml' }],
      runtimeEnvironment: [
        'ENV HOME=/home/agent',
        `ENV SHE_DSH_VERSION=${recipe.version}`,
        'ENV SHE_DSH_SIDECAR_HOST=0.0.0.0',
        'ENV SHE_DSH_SIDECAR_PORT=4103',
        'ENV SHE_DSH_WORKSPACE=/workspace',
        'ENV SHE_DSH_MAX_CONCURRENT_PROMPTS=2',
        'ENV SHE_DSH_PROFILE=acp',
        // Both images ship the overlay and enable per-session routing. The
        // default mode differs: standard for dsh-acp, minimal for
        // dsh-acp-minimal. Persisting these in image ENV keeps a directly
        // restarted sidecar on the intended default as well.
        `ENV SHE_DSH_DEFAULT_MODE=${minimal ? 'minimal' : 'standard'}`,
        'ENV SHE_DSH_MINIMAL_PATCH_PATH=/opt/she/dsh-acp/acp-minimal.cordis.patch.yml',
      ],
      runtimeChecks: [
        'test -f /opt/she/dsh-acp/dsh-acp-sidecar.mjs',
        'test -x /usr/local/bin/she-dsh-acp-start',
        'test -x /usr/local/bin/she-dsh-acp-minimal-start',
        'test -f /opt/she/dsh-acp/acp-minimal.cordis.patch.yml',
      ],
    }
  }
  throw new Error(`runtime-worker image builder is not defined for agent recipe: ${String(recipe.id)}`)
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

function dockerfileLabel(value) {
  return JSON.stringify(String(value))
}

export function validateAgentImageBuildInput(input, recipes = undefined) {
  const agentId = String(input?.agentId ?? '').trim()
  const version = String(input?.version ?? '').trim()
  const baseImage = String(input?.baseImage ?? '').trim()
  const requestedTag = String(input?.tag ?? '').trim()
  const noCache = input?.noCache === true
  if (input?.noCache !== undefined && typeof input.noCache !== 'boolean') throw new Error('noCache must be a boolean')
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(agentId)) throw new Error('agentId is invalid')
  if (!/^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/.test(version)) throw new Error('agent version is invalid')
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,299}$/.test(baseImage)) throw new Error('baseImage is invalid')
  let recipe
  try {
    recipe = sandboxAgentRecipeWithVersion(agentId, version)
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : String(error))
  }
  if (recipes !== undefined && !recipes.some(item => item.id === agentId)) throw new Error(`unknown agent recipe: ${agentId}`)
  const defaultTag = `she-agent-${agentId}:${version.replace(/[^A-Za-z0-9_.-]/g, '-')}`
  const tag = requestedTag === '' ? defaultTag : requestedTag
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,299}$/.test(tag)) throw new Error('image tag is invalid')
  return { agentId, version, baseImage, tag, recipe, noCache }
}

/**
 * Build-time install script.
 *
 * The sandbox later bind-mounts its persistent home over /home/agent, which
 * hides anything installed under /home/agent in the image. Preinstalled Agent
 * binaries therefore must live in the image rootfs outside that mount. We use
 * /opt/she/agents/<id>/<version> and expose only a /usr/local/bin symlink.
 */
export function agentImageInstallScript(recipe) {
  if (recipe === null || typeof recipe !== 'object') throw new Error('agent recipe is invalid')
  if (typeof recipe.id !== 'string' || typeof recipe.version !== 'string' || typeof recipe.binary !== 'string' || typeof recipe.packageName !== 'string') {
    throw new Error('agent recipe install metadata is invalid')
  }
  const prefix = `/opt/she/agents/${recipe.id}/${recipe.version}`
  const allowScripts = recipe.allowScripts ?? [recipe.packageName]
  const npmEngineStrict = recipe.engineStrict === true ? 'NPM_CONFIG_ENGINE_STRICT=true ' : ''
  return [
    'set -eu',
    'export HOME=/root',
    'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    `export NPM_CONFIG_PREFIX="${prefix}"`,
    'export NPM_CONFIG_REGISTRY="${NPM_CONFIG_REGISTRY:-https://registry.npmmirror.com/}"',
    `PREFIX="${prefix}"`,
    'rm -rf "$PREFIX"',
    'mkdir -p "$PREFIX" /usr/local/bin /cache/npm',
    'ALLOW_SCRIPTS_ARG=""',
    'if npm install --help 2>/dev/null | grep -q -- "--allow-scripts"; then',
    `  ALLOW_SCRIPTS_ARG="--allow-scripts=${allowScripts.join(',')}"`,
    'fi',
    `${npmEngineStrict}npm install --global --prefix "$PREFIX" --no-fund --no-audit --loglevel=warn $ALLOW_SCRIPTS_ARG ${recipe.packageName}@${recipe.version}`,
    `ln -sfn "$PREFIX/bin/${recipe.binary}" "/usr/local/bin/${recipe.binary}"`,
    `ln -sfn "$PREFIX" "/opt/she/agents/${recipe.id}/current"`,
    'export PATH="$PREFIX/bin:$PATH"',
    `test -x "/usr/local/bin/${recipe.binary}"`,
    `command -v ${recipe.binary}`,
    '',
  ].join('\n')
}

function agentImageLabelLines(recipe, baseImage) {
  return [
    `LABEL she.agent.id=${dockerfileLabel(recipe.id)}`,
    `LABEL she.agent.version=${dockerfileLabel(recipe.version)}`,
    `LABEL she.agent.binary=${dockerfileLabel(recipe.binary)}`,
    `LABEL she.agent.package=${dockerfileLabel(recipe.packageName)}`,
    `LABEL she.agent.runtime=${dockerfileLabel(recipe.runtime?.kind ?? 'install-only')}`,
    `LABEL she.agent.model-proxy=${dockerfileLabel(recipe.modelProxySupport?.mode ?? 'unsupported')}`,
    `LABEL she.agent.model-proxy-compatible=${recipe.modelProxySupport?.mode === 'unsupported' ? 'false' : 'true'}`,
    `LABEL she.agent.build-schema=${String(AGENT_IMAGE_BUILD_SCHEMA)}`,
    `LABEL she.agent.base-image=${dockerfileLabel(baseImage)}`,
    `LABEL she.agent.install-prefix=${dockerfileLabel(`/opt/she/agents/${recipe.id}/${recipe.version}`)}`,
    `LABEL she.agent.command=${dockerfileLabel(recipe.binary)}`,
    `LABEL she.agent.image-build-mode=${dockerfileLabel(recipe.imageBuildMode ?? 'package')}`,
  ]
}

export function runtimeWorkerSupportFiles(recipe) {
  const spec = runtimeWorkerSpec(recipe)
  if (spec === undefined) return []
  if (Array.isArray(spec.supportFiles)) return spec.supportFiles
  return [{ name: spec.startScriptName, content: spec.startScript, mode: '0755' }]
}

export function runtimeWorkerSidecarAsset(recipe) {
  return runtimeWorkerSpec(recipe)?.sidecarAsset
}

function runtimeWorkerDockerfile(recipe, baseImage) {
  const spec = runtimeWorkerSpec(recipe)
  if (spec === undefined) throw new Error('runtimeWorkerDockerfile requires a runtime-worker recipe')
  // Do not switch to a numbered `agent` user. The broker bind-mounts the
  // persistent host home into /home/agent; under rootless Docker that path is
  // visible as root-owned inside the container, so a UID 1000 process cannot
  // read it. The sandbox still runs with a read-only rootfs, no capabilities,
  // no-new-privileges and a bounded writable home/cache/tmp.
  return [
    `FROM ${baseImage}`,
    'ENV HOME=/home/agent',
    'ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/home/agent/.local/bin',
    `ENV NPM_CONFIG_PREFIX=/opt/she/agents/${recipe.id}/${recipe.version}`,
    'ENV NPM_CONFIG_REGISTRY=https://registry.npmmirror.com/',
    `RUN mkdir -p /opt/she/agents/${recipe.id}/${recipe.version} ${spec.runtimeDir} /usr/local/bin /home/agent /cache/npm`,
    'COPY she-agent-install.sh /tmp/she-agent-install.sh',
    'RUN sh /tmp/she-agent-install.sh && rm -f /tmp/she-agent-install.sh',
    `COPY ${spec.sidecarAsset} ${spec.sidecarDestination}`,
    ...(spec.extraAssets ?? []).map(asset => `COPY ${asset.asset} ${asset.destination}`),
    ...runtimeWorkerSupportFiles(recipe).map(file => `COPY ${file.name} ${file.destination ?? `/usr/local/bin/${file.name}`}`),
    `RUN chmod 0755 ${spec.sidecarDestination} ${runtimeWorkerSupportFiles(recipe).map(file => file.destination ?? `/usr/local/bin/${file.name}`).join(' ')}`,
    ...spec.runtimeEnvironment,
    'WORKDIR /workspace',
    ...agentImageLabelLines(recipe, baseImage),
    'CMD ["sleep", "infinity"]',
    '',
  ].join('\n')
}

export function agentImageDockerfile(recipe, baseImage) {
  if (recipe.imageBuildMode === 'runtime-worker') return runtimeWorkerDockerfile(recipe, baseImage)
  const script = agentImageInstallScript(recipe)
  if (!script.includes('command -v ' + recipe.binary)) {
    throw new Error('agent recipe install script does not verify its binary')
  }
  return [
    `FROM ${baseImage}`,
    'ENV HOME=/home/agent',
    'ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/home/agent/.local/bin',
    `ENV NPM_CONFIG_PREFIX=/opt/she/agents/${recipe.id}/${recipe.version}`,
    'ENV NPM_CONFIG_REGISTRY=https://registry.npmmirror.com/',
    `RUN mkdir -p /opt/she/agents/${recipe.id}/${recipe.version} /usr/local/bin /home/agent /cache/npm`,
    'COPY she-agent-install.sh /tmp/she-agent-install.sh',
    'RUN sh /tmp/she-agent-install.sh && rm -f /tmp/she-agent-install.sh',
    ...agentImageLabelLines(recipe, baseImage),
    'CMD ["sleep", "infinity"]',
    '',
  ].join('\n')
}

export function agentImageSmokeShell(recipe) {
  const smoke = recipe.smoke
  if (smoke === undefined || !Array.isArray(smoke.command) || smoke.command.length === 0) {
    throw new Error('agent recipe smoke command is invalid')
  }
  const timeoutSeconds = Math.max(1, Math.ceil(Number(smoke.timeoutMs ?? 30_000) / 1_000))
  const command = smoke.command.map(shellQuote).join(' ')
  return [
    'set -eu',
    'export HOME=/home/agent',
    'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/home/agent/.local/bin',
    'export XDG_CONFIG_HOME=/home/agent/.config',
    'export XDG_DATA_HOME=/home/agent/.local/share',
    'export XDG_CACHE_HOME=/home/agent/.cache',
    'export SHE_MODEL_PROXY_API_KEY=she-sidecar-managed',
    'export NO_COLOR=1',
    'export TERM=dumb',
    'export CI=1',
    'mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME"',
    `command -v ${recipe.binary}`,
    `test -x "/usr/local/bin/${recipe.binary}"`,
    ...(runtimeWorkerSpec(recipe)?.runtimeChecks ?? []),
    `if command -v timeout >/dev/null 2>&1; then timeout ${String(timeoutSeconds)}s ${command}; else ${command}; fi`,
  ].join('\n')
}

export function agentImageVerifyArgs(tag, recipe) {
  const runtimeWorker = runtimeWorkerSpec(recipe) !== undefined
  return [
    'run', '--rm', '--pull=never', '--network', 'none', '--read-only',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--tmpfs', '/tmp:rw,exec,nosuid,size=128m',
    // Simulate the real sandbox home bind mount. Anything installed only in
    // the image's /home/agent is hidden and must not be treated as preinstalled.
    // Runtime-worker images run as UID 1000, so the throwaway home must be
    // writable by that user rather than root-owned.
    ...(runtimeWorker
      ? ['--mount', 'type=tmpfs,destination=/home/agent,tmpfs-mode=1777,tmpfs-size=268435456']
      : ['--tmpfs', '/home/agent:rw,exec,nosuid,size=256m']),
    '--entrypoint', 'sh', tag, '-lc', agentImageSmokeShell(recipe),
  ]
}

export function agentImageBuildLabelMetadata(recipe) {
  return {
    agentId: recipe.id,
    agentVersion: recipe.version,
    binary: recipe.binary,
    packageName: recipe.packageName,
    runtimeKind: recipe.runtime?.kind ?? null,
    modelProxy: recipe.modelProxySupport?.mode ?? 'unsupported',
    buildSchema: AGENT_IMAGE_BUILD_SCHEMA,
  }
}
