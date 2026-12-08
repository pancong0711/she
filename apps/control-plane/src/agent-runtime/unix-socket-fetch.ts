/** Streaming fetch-compatible HTTP transport over a host Unix domain socket. */

import { request as httpRequest } from 'node:http'

function bodyBuffer(body: RequestInit['body']): Buffer | undefined {
  if (body === null || body === undefined) return undefined
  if (typeof body === 'string') return Buffer.from(body, 'utf8')
  if (body instanceof Uint8Array) return Buffer.from(body)
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  throw new Error('Unix-socket Agent transport only supports buffered request bodies')
}

/**
 * Keep response bodies streaming. Runtime prompt responses are NDJSON streams
 * that may pause on host-mediated tool requests; buffering until `end` would
 * deadlock the prompt before the host can read the tool request.
 */
export function createStreamingUnixSocketFetch(socketPath: string): typeof fetch {
  return async (input, init = {}) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(rawUrl)
    const headers = new Headers(init.headers)
    const body = bodyBuffer(init.body)
    if (body !== undefined && !headers.has('content-length')) headers.set('content-length', String(body.byteLength))
    return await new Promise<Response>((resolvePromise, rejectPromise) => {
      const request = httpRequest({
        socketPath,
        path: `${url.pathname}${url.search}`,
        method: init.method ?? 'GET',
        headers: Object.fromEntries(headers.entries()),
      }, response => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            response.on('data', chunk => controller.enqueue(new Uint8Array(Buffer.from(chunk))))
            response.on('end', () => controller.close())
            response.on('error', error => controller.error(error))
          },
          cancel() {
            response.destroy()
          },
        })
        const responseHeaders = new Headers()
        for (const [key, value] of Object.entries(response.headers)) {
          if (value === undefined) continue
          if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, item)
          else responseHeaders.set(key, value)
        }
        resolvePromise(new Response(stream, { status: response.statusCode ?? 502, headers: responseHeaders }))
      })
      request.on('error', rejectPromise)
      const signal = init.signal
      const onAbort = (): void => { request.destroy(new Error('Agent Unix-socket request aborted')) }
      if (signal?.aborted === true) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      request.once('close', () => signal?.removeEventListener('abort', onAbort))
      if (body === undefined) request.end()
      else request.end(body)
    })
  }
}
