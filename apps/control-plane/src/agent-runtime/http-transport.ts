/** Shared fetch transport for sandbox Agent HTTP APIs exposed over Unix sockets. */

import { request as httpRequest } from 'node:http'

function requestBodyBuffer(body: RequestInit['body']): Buffer | undefined {
  if (body === null || body === undefined) return undefined
  if (typeof body === 'string') return Buffer.from(body, 'utf8')
  if (body instanceof Uint8Array) return Buffer.from(body)
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  throw new Error('Unix-socket Agent transport only supports buffered request bodies')
}

/** Fetch-compatible HTTP transport over a host Unix domain socket. */
export function createUnixSocketFetch(socketPath: string): typeof fetch {
  return async (input, init = {}) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(rawUrl)
    const headers = new Headers(init.headers)
    const body = requestBodyBuffer(init.body)
    if (body !== undefined && !headers.has('content-length')) headers.set('content-length', String(body.byteLength))
    return await new Promise<Response>((resolvePromise, rejectPromise) => {
      const request = httpRequest({
        socketPath,
        path: `${url.pathname}${url.search}`,
        method: init.method ?? 'GET',
        headers: Object.fromEntries(headers.entries()),
      }, response => {
        const chunks: Buffer[] = []
        response.on('data', chunk => chunks.push(Buffer.from(chunk)))
        response.on('error', rejectPromise)
        response.on('end', () => {
          const responseHeaders = new Headers()
          for (const [key, value] of Object.entries(response.headers)) {
            if (value === undefined) continue
            if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, item)
            else responseHeaders.set(key, value)
          }
          resolvePromise(new Response(Buffer.concat(chunks), {
            status: response.statusCode ?? 502,
            headers: responseHeaders,
          }))
        })
      })
      request.on('error', rejectPromise)
      const signal = init.signal
      const onAbort = (): void => { request.destroy(new Error('agent request aborted')) }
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
