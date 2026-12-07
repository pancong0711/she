/** Reusable protocol-level conformance checks for runtime sidecar backends. */

import type { AgentEvent } from '@she/protocol'
import { RuntimeHttpClient } from './client.js'
import {
  SHE_AGENT_RUNTIME_PROTOCOL_VERSION,
  type RuntimeConformanceCheck,
  type RuntimeConformanceReport,
} from './protocol.js'
import { RuntimeSidecarServer, type RuntimeBackend } from './sidecar.js'

export interface RuntimeConformanceOptions {
  /** Send one real prompt. Disabled by default because it may cost model tokens. */
  readonly promptProbe?: boolean
  readonly promptText?: string
  readonly timeoutMs?: number
}

function check(id: string, ok: boolean, detail?: string): RuntimeConformanceCheck {
  return { id, ok, ...(detail === undefined ? {} : { detail }) }
}

function isTerminalEvent(event: AgentEvent): boolean {
  return event.kind === 'turn-end'
}

/** Run basic protocol checks against a backend through the real sidecar/client path. */
export async function runRuntimeConformance(
  backend: RuntimeBackend,
  options: RuntimeConformanceOptions = {},
): Promise<RuntimeConformanceReport> {
  const checks: RuntimeConformanceCheck[] = []
  const sidecar = new RuntimeSidecarServer({
    backend,
    bearerToken: 'conformance-token',
    toolRequestTimeoutMs: options.timeoutMs ?? 10_000,
  })
  const started = await sidecar.start('127.0.0.1', 0)
  const client = new RuntimeHttpClient({
    baseUrl: started.endpoint,
    bearerToken: 'conformance-token',
    timeoutMs: options.timeoutMs ?? 10_000,
  })
  try {
    try {
      const health = await client.health()
      checks.push(check('health', health.ok && health.protocolVersion === SHE_AGENT_RUNTIME_PROTOCOL_VERSION, health.detail))
    } catch (error) {
      checks.push(check('health', false, error instanceof Error ? error.message : String(error)))
    }
    try {
      const capabilities = await client.capabilities()
      checks.push(check(
        'capabilities',
        capabilities.protocolVersion === SHE_AGENT_RUNTIME_PROTOCOL_VERSION
          && capabilities.capabilities.includes('session.create')
          && capabilities.capabilities.includes('prompt.stream'),
        capabilities.capabilities.join(','),
      ))
    } catch (error) {
      checks.push(check('capabilities', false, error instanceof Error ? error.message : String(error)))
    }

    let sessionId: string | undefined
    try {
      const session = await client.createSession({
        sessionKey: `conformance-${Date.now().toString(36)}`,
        workspace: { key: 'workspace', path: '/workspace' },
        metadata: { conformance: 'true' },
      })
      sessionId = session.sessionId
      checks.push(check('session.create', session.state !== 'closed', session.state))
      const loaded = await client.getSession(session.sessionId)
      checks.push(check('session.get', loaded.sessionId === session.sessionId))
      const resumed = await client.resumeSession(session.sessionId)
      checks.push(check('session.resume', resumed.sessionId === session.sessionId))
    } catch (error) {
      checks.push(check('session.lifecycle', false, error instanceof Error ? error.message : String(error)))
    }

    if (options.promptProbe === true && sessionId !== undefined) {
      try {
        let terminal = false
        let sawLine = false
        for await (const line of client.prompt(sessionId, {
          promptId: `conformance-${Date.now().toString(36)}`,
          text: options.promptText ?? 'SHE runtime conformance probe. Reply with OK.',
          metadata: { conformance: 'true' },
        })) {
          sawLine = true
          if (line.type === 'event' && isTerminalEvent(line.event)) terminal = true
          if (line.type === 'event' && line.event.kind === 'error') {
            throw new Error(line.event.error.message)
          }
        }
        checks.push(check('prompt.stream', sawLine && terminal, terminal ? 'terminal event observed' : 'missing turn-end'))
      } catch (error) {
        checks.push(check('prompt.stream', false, error instanceof Error ? error.message : String(error)))
      }
    }

    if (sessionId !== undefined) {
      try {
        await client.cancel(sessionId)
        checks.push(check('prompt.cancel', true))
      } catch (error) {
        checks.push(check('prompt.cancel', false, error instanceof Error ? error.message : String(error)))
      }
      try {
        await client.disposeSession(sessionId)
        checks.push(check('session.dispose', true))
      } catch (error) {
        checks.push(check('session.dispose', false, error instanceof Error ? error.message : String(error)))
      }
    }
  } finally {
    await sidecar.close()
  }
  return { ok: checks.every(item => item.ok), checks }
}
