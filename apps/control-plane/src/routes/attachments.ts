/** Inbound gateway attachment upload route. */

import type { AttachmentRef, GatewayAttachmentUploadResult } from '@she/protocol'
import { sheError } from '@she/protocol'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import { AttachmentStoreError } from '../attachment-store.js'
import type { RouteContext } from './types.js'

export interface AttachmentRouteAuth {
  readonly kind: 'owner' | 'connector'
  readonly connectorId?: string
}

export interface AttachmentRouteHandlers {
  upload(input: {
    readonly fileName: string
    readonly mediaType?: string
    readonly bytes: Uint8Array
    readonly connectorId?: string
  }): Promise<AttachmentRef>
}

async function readBody(request: RouteContext['request'], maxBytes: number): Promise<Uint8Array> {
  const declared = Number(request.headers['content-length'] ?? '0')
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new AttachmentStoreError('invalid_request', `attachment exceeds maximum size ${String(maxBytes)} bytes`)
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk)
    size += buffer.byteLength
    if (size > maxBytes) {
      throw new AttachmentStoreError('invalid_request', `attachment exceeds maximum size ${String(maxBytes)} bytes`)
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

function errorStatus(error: unknown): number {
  if (!(error instanceof AttachmentStoreError)) return 500
  if (error.code === 'not_found') return 404
  if (error.code === 'forbidden') return 403
  if (error.code === 'conflict') return 409
  if (error.message.includes('exceeds maximum size')) return 413
  return 400
}

/**
 * POST /v1/attachments?fileName=<name>&mediaType=<type>
 *
 * The body is the raw attachment bytes (not multipart), which keeps large
 * uploads out of the control plane's JSON request path. Connector tokens are
 * allowed here and the uploading connector id is stored with the attachment.
 */
export async function handleAttachmentRoutes(
  context: RouteContext,
  handlers: AttachmentRouteHandlers | undefined,
  auth: AttachmentRouteAuth,
  maxBytes: number,
): Promise<boolean> {
  const { request, response, url } = context
  if (request.method !== 'POST' || url.pathname !== '/v1/attachments') return false
  if (handlers === undefined) {
    jsonWrite(response, 404, resultErr(sheError('not_found', 'attachment upload is not configured')))
    return true
  }
  const fileName = url.searchParams.get('fileName')?.trim() ?? ''
  const mediaType = url.searchParams.get('mediaType')?.trim() || undefined
  if (fileName === '') {
    jsonWrite(response, 400, resultErr(sheError('invalid_request', 'fileName query parameter is required')))
    return true
  }
  try {
    const bytes = await readBody(request, maxBytes)
    const attachment = await handlers.upload({
      fileName,
      ...(mediaType === undefined ? {} : { mediaType }),
      bytes,
      ...(auth.kind === 'connector' && auth.connectorId !== undefined ? { connectorId: auth.connectorId } : {}),
    })
    const result: GatewayAttachmentUploadResult = { attachment }
    jsonWrite(response, 200, resultOk(result))
  } catch (error) {
    if (error instanceof AttachmentStoreError) {
      const code = error.code === 'invalid_request' && error.message.includes('exceeds maximum size')
        ? 'invalid_request'
        : error.code
      jsonWrite(response, errorStatus(error), resultErr(sheError(code, error.message)))
      return true
    }
    jsonWrite(response, 500, resultErr(sheError('internal', error instanceof Error ? error.message : String(error))))
  }
  return true
}
