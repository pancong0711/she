/** Companion job API and NDJSON progress events. */

import { apiBase, localActionHeaders } from './http.js'

export interface JobSummary {
  readonly id: string
  readonly kind: string
  readonly status: 'queued' | 'running' | 'succeeded' | 'failed'
  readonly createdAt: number
  readonly startedAt: number | null
  readonly finishedAt: number | null
  readonly exitCode: number | null
}

export type JobEvent =
  | { readonly at: number; readonly type: 'log'; readonly stream: 'stdout' | 'stderr'; readonly text: string }
  | { readonly at: number; readonly type: 'system'; readonly text: string }
  | {
      readonly at: number
      readonly type: 'check'
      readonly status: 'ok' | 'warn' | 'fail'
      readonly label: string
      readonly detail: string
      readonly requirement?: 'required' | 'recommended' | 'sandbox' | 'runtime' | 'development' | string
      readonly feature?: string
      readonly remediation?: string
    }
  | { readonly at: number; readonly type: 'status'; readonly status: JobSummary['status'] }
  | { readonly at: number; readonly type: 'done'; readonly status: JobSummary['status']; readonly exitCode: number }

export async function startJob(kind: string, options: Readonly<Record<string, unknown>> = {}): Promise<JobSummary> {
  const response = await fetch(`${apiBase()}/api/jobs`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'x-she-local-action': '1',
    },
    body: JSON.stringify({ kind, ...options }),
  })
  const payload = await response.json() as { ok: boolean; value?: JobSummary; error?: { message?: string } }
  if (!response.ok || !payload.ok || payload.value === undefined) {
    throw new Error(payload.error?.message ?? `job start failed: HTTP ${response.status}`)
  }
  return payload.value
}

export async function* streamJobEvents(jobId: string, signal?: AbortSignal): AsyncIterable<JobEvent> {
  const response = await fetch(`${apiBase()}/api/jobs/${encodeURIComponent(jobId)}/events`, {
    headers: { accept: 'application/x-ndjson' },
    ...(signal === undefined ? {} : { signal }),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`)
  if (response.body === null) return
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line !== '') yield JSON.parse(line) as JobEvent
        newline = buffer.indexOf('\n')
      }
    }
    const tail = buffer.trim()
    if (tail !== '') yield JSON.parse(tail) as JobEvent
  } finally {
    reader.releaseLock()
  }
}
