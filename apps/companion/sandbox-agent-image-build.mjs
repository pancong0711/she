/** Deterministic Dockerfile and verification command generation for preinstalled Agent images. */

import { sandboxAgentRecipeWithVersion } from './sandbox-agent-recipes.mjs'

export const AGENT_IMAGE_BUILD_SCHEMA = 1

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

/** Use the same reviewed install script for image builds and in-sandbox bootstrap. */
export function agentImageInstallScript(recipe) {
  const command = recipe?.install?.command
  if (!Array.isArray(command) || command.length < 3 || command[0] !== 'sh' || command[2] === undefined) {
    throw new Error('agent recipe install command is invalid')
  }
  return String(command[2])
}

export function agentImageDockerfile(recipe, baseImage) {
  const script = agentImageInstallScript(recipe)
  if (!script.includes('command -v ' + recipe.binary)) {
    throw new Error('agent recipe install script does not verify its binary')
  }
  return [
    `FROM ${baseImage}`,
    'ENV HOME=/home/agent',
    'ENV PATH=/home/agent/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    'ENV NPM_CONFIG_PREFIX=/home/agent/.local',
    'ENV NPM_CONFIG_REGISTRY=https://registry.npmmirror.com/',
    'RUN mkdir -p /home/agent/.local /home/agent/.config /home/agent/.local/share /home/agent/.agents /cache/npm',
    'COPY she-agent-install.sh /tmp/she-agent-install.sh',
    'RUN sh /tmp/she-agent-install.sh && rm -f /tmp/she-agent-install.sh',
    `LABEL she.agent.id=${dockerfileLabel(recipe.id)}`,
    `LABEL she.agent.version=${dockerfileLabel(recipe.version)}`,
    `LABEL she.agent.binary=${dockerfileLabel(recipe.binary)}`,
    `LABEL she.agent.package=${dockerfileLabel(recipe.packageName)}`,
    `LABEL she.agent.runtime=${dockerfileLabel(recipe.runtime?.kind ?? 'install-only')}`,
    `LABEL she.agent.model-proxy=${dockerfileLabel(recipe.modelProxySupport?.mode ?? 'unsupported')}`,
    `LABEL she.agent.model-proxy-compatible=${recipe.modelProxySupport?.mode === 'unsupported' ? 'false' : 'true'}`,
    `LABEL she.agent.build-schema=${String(AGENT_IMAGE_BUILD_SCHEMA)}`,
    `LABEL she.agent.base-image=${dockerfileLabel(baseImage)}`,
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
    'export HOME=/tmp',
    'export PATH=/home/agent/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    'export XDG_CONFIG_HOME=/tmp/.config',
    'export XDG_DATA_HOME=/tmp/.local/share',
    'export XDG_CACHE_HOME=/tmp/.cache',
    'export SHE_MODEL_PROXY_API_KEY=she-sidecar-managed',
    'export NO_COLOR=1',
    'export TERM=dumb',
    'export CI=1',
    'mkdir -p "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME"',
    `command -v ${recipe.binary}`,
    `if command -v timeout >/dev/null 2>&1; then timeout ${String(timeoutSeconds)}s ${command}; else ${command}; fi`,
  ].join('\n')
}

export function agentImageVerifyArgs(tag, recipe) {
  return [
    'run', '--rm', '--pull=never', '--network', 'none', '--read-only',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--tmpfs', '/tmp:rw,exec,nosuid,size=128m',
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
