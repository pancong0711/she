/** Minimal JSON response helpers for the Unix-socket HTTP gateway. */

import type { ServerResponse } from 'node:http'
import type { SheError } from '@she/protocol'

export function jsonWrite(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  response.end(body)
}

export function resultOk<T>(value: T): { ok: true; value: T } {
  return { ok: true, value }
}

export function resultErr(error: SheError): { ok: false; error: SheError } {
  return { ok: false, error }
}
