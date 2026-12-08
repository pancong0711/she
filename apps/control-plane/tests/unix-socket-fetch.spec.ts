import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createStreamingUnixSocketFetch } from '../src/agent-runtime/unix-socket-fetch.js'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(run => run())) })

describe('createStreamingUnixSocketFetch', () => {
  it('exposes response chunks before the stream ends', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'she-unix-fetch-'))
    cleanup.push(() => rm(dir, { recursive: true, force: true }))
    const socketPath = join(dir, 'agent.sock')
    let releaseEnd!: () => void
    const endGate = new Promise<void>(resolvePromise => { releaseEnd = resolvePromise })
    const server = createServer(async (request, response) => {
      for await (const _chunk of request) { /* drain */ }
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.write('{"type":"event","event":{"kind":"text-delta","text":"first"}}\n')
      await endGate
      response.end('{"type":"end"}\n')
    })
    server.listen(socketPath)
    await once(server, 'listening')
    cleanup.push(async () => {
      server.closeAllConnections()
      server.close()
      await once(server, 'close').catch(() => undefined)
    })

    const response = await createStreamingUnixSocketFetch(socketPath)('http://she-agent/prompt', {
      method: 'POST',
      body: '{}',
    })
    const reader = response.body?.getReader()
    expect(reader).toBeDefined()
    const first = await Promise.race([
      reader!.read(),
      new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('response was buffered')), 500)),
    ])
    expect(new TextDecoder().decode(first.value)).toContain('text-delta')
    releaseEnd()
    const rest = await reader!.read()
    expect(new TextDecoder().decode(rest.value)).toContain('"end"')
  })
})
