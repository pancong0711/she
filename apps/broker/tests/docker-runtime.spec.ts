import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DockerCliRuntime, bindMountArg, buildDockerRunArgs, buildModelProxySidecarArgs, sandboxEnvironment, type DockerContainerSpec, type DockerProxySidecarSpec } from '@she/broker'

const cleanup: string[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(path => rm(path, { recursive: true, force: true }))) })

function spec(overrides: Partial<DockerContainerSpec> = {}): DockerContainerSpec {
  return {
    containerName: 'she-sbx-test',
    sandboxName: 'sbx-test',
    role: 'worker',
    image: 'node:24-bookworm',
    networkMode: 'egress',
    workspacePath: '/host/sandboxes/sbx-test/workspace',
    inboxPath: '/host/sandboxes/sbx-test/inbox',
    outboxPath: '/host/sandboxes/sbx-test/outbox',
    homePath: '/host/sandboxes/sbx-test/home',
    cachePath: '/host/sandboxes/sbx-test/cache',
    resources: { cpus: 1, memoryMb: 1024, pids: 256 },
    command: ['sleep', 'infinity'],
    ...overrides,
  }
}

function sidecarSpec(overrides: Partial<DockerProxySidecarSpec> = {}): DockerProxySidecarSpec {
  return {
    containerName: 'she-sbx-test-model-proxy',
    sandboxName: 'sbx-test',
    image: 'she-model-proxy-sidecar:test',
    networkName: 'she-sbx-test',
    socketPath: '/run/user/1000/she/model-proxy.sock',
    ...overrides,
  }
}

function mountValues(args: readonly string[]): string[] {
  return args.flatMap((arg, index) => arg === '--mount' ? [args[index + 1]!] : [])
}

describe('Docker run argv', () => {
  it('uses valid read-write and read-only --mount syntax', () => {
    const args = buildDockerRunArgs(spec({
      extraMounts: [
        { source: '/host/legacy', destination: '/legacy', readOnly: true },
        { source: '/host/extra', destination: '/home/agent/extra', readOnly: false },
      ],
    }))
    const mounts = mountValues(args)
    expect(mounts).toEqual([
      'type=bind,src=/host/sandboxes/sbx-test/workspace,dst=/workspace',
      'type=bind,src=/host/sandboxes/sbx-test/inbox,dst=/inbox,readonly',
      'type=bind,src=/host/sandboxes/sbx-test/outbox,dst=/outbox',
      'type=bind,src=/host/sandboxes/sbx-test/home,dst=/home/agent',
      'type=bind,src=/host/sandboxes/sbx-test/cache,dst=/cache',
      'type=bind,src=/host/legacy,dst=/legacy,readonly',
      'type=bind,src=/host/extra,dst=/home/agent/extra',
    ])
    expect(mounts.some(mount => mount.endsWith(',rw'))).toBe(false)
  })

  it('allows overriding the npm registry for restricted networks', () => {
    expect(sandboxEnvironment({ SHE_NPM_REGISTRY: 'https://registry.example.test/' }))
      .toContain('NPM_CONFIG_REGISTRY=https://registry.example.test/')
    expect(sandboxEnvironment({})).toContain('NPM_CONFIG_REGISTRY=https://registry.npmmirror.com/')
  })

  it('adds only broker-supplied non-secret environment overrides', () => {
    const args = buildDockerRunArgs(spec({ environment: { SHE_MODEL_PROXY_BASE_URL: 'http://proxy:8080/v1' } }))
    expect(args).toContain('SHE_MODEL_PROXY_BASE_URL=http://proxy:8080/v1')
    expect(args).not.toContain('SHE_MODEL_PROXY_API_KEY')
  })

  it('keeps main-container /tmp executable for agent toolchains while retaining isolation', () => {
    const args = buildDockerRunArgs(spec())
    expect(args).toEqual(expect.arrayContaining([
      '--tmpfs', '/tmp:rw,exec,nosuid,size=256m',
    ]))
    expect(args).toContain('--read-only')
    expect(args).toContain('--cap-drop')
    expect(args).not.toContain('--privileged')
  })

  it('publishes only declared agent ports on loopback', () => {
    const args = buildDockerRunArgs(spec({ publishedPorts: [4096] }))
    const publishIndex = args.indexOf('--publish')
    expect(publishIndex).toBeGreaterThan(0)
    expect(args[publishIndex + 1]).toBe('127.0.0.1::4096')
  })

  it('builds a locked-down sidecar on the internal network with only the private socket mount', () => {
    const args = buildModelProxySidecarArgs(sidecarSpec())
    expect(args).toEqual(expect.arrayContaining([
      '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--network', 'she-sbx-test',
      '--env', 'SHE_MODEL_PROXY_LISTEN_PORT=8080',
      '--env', 'SHE_MODEL_PROXY_SOCKET=/run/she/model-proxy.sock',
    ]))
    expect(mountValues(args)).toEqual(['type=bind,src=/run/user/1000/she/model-proxy.sock,dst=/run/she/model-proxy.sock,readonly'])
    expect(args.slice(-2)).toEqual(['node', '/opt/she/model-proxy-bridge.mjs'])
    expect(args).not.toContain('--publish')
  })

  it('adds only the writable Agent UDS directory to the internal-network sidecar', () => {
    const args = buildModelProxySidecarArgs(sidecarSpec({
      agentUpstream: 'she-sbx-test:4096',
      agentSocketFile: '/host/sandboxes/sbx-test/agent-runtime/agent.sock',
    }))
    expect(args).toEqual(expect.arrayContaining([
      '--env', 'SHE_AGENT_UPSTREAM=she-sbx-test:4096',
      '--env', 'SHE_AGENT_SOCKET=/run/she-agent/agent.sock',
    ]))
    expect(mountValues(args)).toEqual([
      'type=bind,src=/host/sandboxes/sbx-test/agent-runtime,dst=/run/she-agent',
      'type=bind,src=/run/user/1000/she/model-proxy.sock,dst=/run/she/model-proxy.sock,readonly',
    ])
    expect(args).not.toContain('--publish')
  })

  it('uses an explicit host user only for rootful Docker sidecars', () => {
    const rootful = buildModelProxySidecarArgs(sidecarSpec({ user: '1000:1000' }))
    expect(rootful).toEqual(expect.arrayContaining(['--user', '1000:1000']))
    const rootless = buildModelProxySidecarArgs(sidecarSpec())
    expect(rootless).not.toContain('--user')
  })

  it('mounts the capability directory so atomic token rotation is visible to the sidecar', () => {
    const args = buildModelProxySidecarArgs(sidecarSpec({ capabilityTokenFile: '/host/sandboxes/sbx-test/model-proxy/token' }))
    expect(args).toEqual(expect.arrayContaining([
      '--env', 'SHE_MODEL_PROXY_CAPABILITY_FILE=/run/she/model-proxy/token',
    ]))
    expect(mountValues(args)).toContain('type=bind,src=/host/sandboxes/sbx-test/model-proxy,dst=/run/she/model-proxy,readonly')
    expect(mountValues(args)).not.toContain('type=bind,src=/host/sandboxes/sbx-test/model-proxy/token,dst=/run/she/model-proxy/token,readonly')
  })

  it('marks a read-only workspace and preserves fixed hardening flags', () => {
    const args = buildDockerRunArgs(spec({ workspaceReadOnly: true }))
    expect(bindMountArg('/src', '/dst', false)).toBe('type=bind,src=/src,dst=/dst')
    expect(bindMountArg('/src', '/dst', true)).toBe('type=bind,src=/src,dst=/dst,readonly')
    expect(args).toContain('--read-only')
    expect(args).toContain('no-new-privileges')
    expect(args).toContain('--pull=never')
    expect(args).toContain('NPM_CONFIG_REGISTRY=https://registry.npmmirror.com/')
    expect(args).toContain('sleep')
    expect(args.slice(-2)).toEqual(['sleep', 'infinity'])
    expect(mountValues(args)[0]).toContain(',readonly')
  })
})

describe('Docker CLI image acquisition', () => {
  it('streams image pull progress and treats exit as completion', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-docker-pull-'))
    cleanup.push(root)
    const fakeDocker = join(root, 'docker')
    await writeFile(fakeDocker, `#!/bin/sh\nif [ "$1" = image ]; then exit 1; fi\nif [ "$1" = pull ]; then\n  echo "layer-a: Pulling fs layer"\n  printf "layer-a: Downloading 50%%\\r"\n  echo "layer-a: Pull complete"\n  exit 0\nfi\nexit 0\n`)
    await chmod(fakeDocker, 0o755)
    const runtime = new DockerCliRuntime(fakeDocker, 1_000, 5_000)
    const events: string[] = []
    await runtime.pull('node:24-bookworm', event => events.push(event.type === 'progress' ? `progress:${event.line}` : event.type))
    expect(events.some(event => event.startsWith('progress:layer-a: Pulling fs layer'))).toBe(true)
    expect(events.some(event => event.includes('Downloading 50%'))).toBe(true)
    expect(events.at(-1)).toBe('done')
  })

  it('returns bounded container logs from stdout and stderr', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-docker-logs-'))
    cleanup.push(root)
    const fakeDocker = join(root, 'docker')
    await writeFile(fakeDocker, `#!/bin/sh
if [ "$1" = logs ]; then
  echo "stdout line"
  echo "stderr line" >&2
  exit 0
fi
exit 0
`)
    await chmod(fakeDocker, 0o755)
    const runtime = new DockerCliRuntime(fakeDocker, 1_000, 5_000)
    await expect(runtime.logs('she-test', 100)).resolves.toEqual({
      lines: ['stdout line', 'stderr line'], truncated: false,
    })
  })

  it('reports truncated container logs when more than the requested tail exists', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-docker-logs-truncated-'))
    cleanup.push(root)
    const fakeDocker = join(root, 'docker')
    await writeFile(fakeDocker, `#!/bin/sh
if [ "$1" = logs ]; then
  echo "line-1"
  echo "line-2"
  echo "line-3"
  exit 0
fi
exit 0
`)
    await chmod(fakeDocker, 0o755)
    const runtime = new DockerCliRuntime(fakeDocker, 1_000, 5_000)
    await expect(runtime.logs('she-test', 2)).resolves.toEqual({
      lines: ['line-2', 'line-3'], truncated: true,
    })
  })


  it('detects truncation before filtering blank output lines', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-docker-logs-blank-tail-'))
    cleanup.push(root)
    const fakeDocker = join(root, 'docker')
    await writeFile(fakeDocker, `#!/bin/sh
if [ "$1" = logs ]; then
  printf 'a\nb\n\nc\n'
  exit 0
fi
exit 0
`)
    await chmod(fakeDocker, 0o755)
    const runtime = new DockerCliRuntime(fakeDocker, 1_000, 5_000)
    await expect(runtime.logs('she-test', 3)).resolves.toEqual({
      lines: ['b', 'c'], truncated: true,
    })
  })

  it('scopes inspect to containers and maps missing, malformed and exited output without treating arrays as stopped', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-docker-container-inspect-'))
    cleanup.push(root)
    const fakeDocker = join(root, 'docker')
    await writeFile(fakeDocker, `#!/bin/sh
# Container-scoped inspect: $1=container $2=inspect $3=--format $4={{json .}} $5=name
if [ "$1" = container ] && [ "$2" = inspect ]; then
  case "$5" in
    missing) echo "error: no such container: missing" >&2; exit 1 ;;
    network-collision) echo "error: no such container: network-collision" >&2; exit 1 ;;
    malformed) echo '[]'; exit 0 ;;
    empty-object) echo '{}'; exit 0 ;;
    no-id) echo '{"Config":{"Image":"node:24"},"State":{"Status":"exited","Running":false,"ExitCode":0}}'; exit 0 ;;
    exited) echo '{"Id":"abc","Config":{"Image":"node:24"},"State":{"Status":"exited","Running":false,"ExitCode":0}}'; exit 0 ;;
  esac
fi
# Decoy: generic docker inspect resolves a same-named network when the
# container is gone and returns a JSON object without State.
if [ "$1" = inspect ] && [ "$4" = network-collision ]; then
  echo '{"Name":"network-collision","Id":"net-1","Driver":"bridge"}'; exit 0
fi
exit 1
`)
    await chmod(fakeDocker, 0o755)
    const runtime = new DockerCliRuntime(fakeDocker, 1_000, 5_000)
    await expect(runtime.inspect('missing')).resolves.toEqual({ state: 'missing' })
    await expect(runtime.inspect('network-collision')).resolves.toEqual({ state: 'missing' })
    await expect(runtime.inspect('malformed')).resolves.toMatchObject({
      state: 'unknown',
      detail: expect.stringContaining('unexpected JSON value'),
    })
    await expect(runtime.inspect('empty-object')).resolves.toMatchObject({
      state: 'unknown',
      detail: expect.stringContaining('did not include container state'),
    })
    await expect(runtime.inspect('no-id')).resolves.toMatchObject({
      state: 'unknown',
      detail: expect.stringContaining('did not include container id'),
    })
    await expect(runtime.inspect('exited')).resolves.toMatchObject({
      state: 'stopped',
      image: 'node:24',
      detail: 'exited',
      exitCode: 0,
    })
  })

  it('inspects image ID, repository digests and labels without starting a container', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-docker-image-inspect-'))
    cleanup.push(root)
    const imageId = `sha256:${'a'.repeat(64)}`
    const digest = `she-agent-opencode@sha256:${'b'.repeat(64)}`
    const fakeDocker = join(root, 'docker')
    await writeFile(fakeDocker, `#!/bin/sh
if [ "$1" = image ] && [ "$2" = inspect ]; then
  printf '%s\n' '{"Id":"${imageId}","RepoDigests":["${digest}"],"Size":123456,"Config":{"Labels":{"she.agent.id":"opencode","she.agent.version":"2.4.2","unrelated":"ignored"}}}'
  exit 0
fi
exit 1
`)
    await chmod(fakeDocker, 0o755)
    const runtime = new DockerCliRuntime(fakeDocker, 1_000, 5_000)
    await expect(runtime.inspectImage('she-agent-opencode:2.4.2')).resolves.toEqual({
      imageId,
      repoDigests: [digest],
      sizeBytes: 123456,
      labels: {
        'she.agent.id': 'opencode',
        'she.agent.version': '2.4.2',
        unrelated: 'ignored',
      },
    })
  })

  it('checks an image for an agent binary in a no-network throwaway container', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-docker-agent-check-'))
    cleanup.push(root)
    const callsPath = join(root, 'calls.log')
    const fakeDocker = join(root, 'docker')
    await writeFile(fakeDocker, `#!/bin/sh
echo "$@" >> "$CALLS"
exit 0
`)
    await chmod(fakeDocker, 0o755)
    process.env.CALLS = callsPath
    try {
      const runtime = new DockerCliRuntime(fakeDocker, 1_000, 5_000)
      await expect(runtime.checkImageBinary('agent:test', 'opencode')).resolves.toEqual({ available: true })
      const call = (await readFile(callsPath, 'utf8')).trim()
      expect(call).toContain('run --rm --pull=never --network none --read-only')
      expect(call).toContain('--tmpfs /home/agent:rw,exec,nosuid,size=16m')
      expect(call).toContain('export HOME=/home/agent')
      expect(call).toContain('export PATH="/usr/local/sbin:/usr/local/bin:')
      expect(call).toContain('command -v opencode')
    } finally {
      delete process.env.CALLS
    }
  })

  it('builds the sidecar image without registry access using a local base image', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-docker-build-'))
    cleanup.push(root)
    const callsPath = join(root, 'calls.log')
    const fakeDocker = join(root, 'docker')
    await writeFile(fakeDocker, `#!/bin/sh
echo "$@" >> "$CALLS"
exit 0
`)
    await chmod(fakeDocker, 0o755)
    process.env.CALLS = callsPath
    try {
      const runtime = new DockerCliRuntime(fakeDocker, 1_000, 5_000)
      await runtime.buildImage({
        contextDir: join(root, 'context'),
        dockerfile: join(root, 'context', 'Dockerfile'),
        tag: 'she-model-proxy-sidecar:test',
        buildArgs: { SHE_MODEL_PROXY_BASE_IMAGE: 'local-node:test' },
      })
      const call = (await readFile(callsPath, 'utf8')).trim()
      expect(call).toContain('build --pull=false --network none')
      expect(call).toContain('--build-arg SHE_MODEL_PROXY_BASE_IMAGE=local-node:test')
      expect(call).toContain('-t she-model-proxy-sidecar:test')
    } finally {
      delete process.env.CALLS
    }
  })

  it('explains rootless cgroup delegation when Docker rejects NanoCPUs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-docker-cgroup-hint-'))
    cleanup.push(root)
    const fakeDocker = join(root, 'docker')
    await writeFile(fakeDocker, `#!/bin/sh
if [ "$1" = image ]; then exit 1; fi
if [ "$1" = pull ]; then exit 0; fi
if [ "$1" = run ]; then
  echo "docker: Error response from daemon: NanoCPUs can not be set, as your kernel does not support CPU CFS scheduler or the cgroup is not mounted" >&2
  exit 125
fi
exit 0
`)
    await chmod(fakeDocker, 0o755)
    const runtime = new DockerCliRuntime(fakeDocker, 1_000, 5_000)
    await expect(runtime.createContainer(spec())).rejects.toThrow(/NanoCPUs can not be set[\s\S]*Delegate=cpu cpuset io memory pids/)
  })

  it('pulls a missing image explicitly before docker run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'she-docker-runtime-'))
    cleanup.push(root)
    const callsPath = join(root, 'calls.log')
    const fakeDocker = join(root, 'docker')
    await writeFile(fakeDocker, `#!/bin/sh\necho "$@" >> "$CALLS"\nif [ "$1" = image ]; then exit 1; fi\nif [ "$1" = pull ]; then exit 0; fi\nif [ "$1" = run ]; then exit 0; fi\nexit 0\n`)
    await chmod(fakeDocker, 0o755)
    process.env.CALLS = callsPath
    try {
      const runtime = new DockerCliRuntime(fakeDocker, 1_000, 5_000)
      await runtime.createContainer(spec())
      const calls = (await readFile(callsPath, 'utf8')).trim().split('\n')
      expect(calls[0]).toContain('image inspect node:24-bookworm')
      expect(calls[1]).toContain('pull node:24-bookworm')
      expect(calls[2]).toContain('run -d --pull=never')
    } finally {
      delete process.env.CALLS
    }
  })
})
