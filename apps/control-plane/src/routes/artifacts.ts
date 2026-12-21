/** Read-only artifact metadata and download routes. */

import { readFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import type { Artifact, ArtifactRepository } from '@she/core'
import type { ArtifactListItem } from '@she/protocol'
import { sheError } from '@she/protocol'
import { mediaTypeForFileName } from '../artifact-media.js'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export interface ArtifactRouteAuth {
  readonly kind: 'owner' | 'connector'
  readonly connectorId?: string
  readonly principalId?: string
}

export interface ArtifactRouteAuthorizationInput {
  readonly taskId?: string
  readonly artifact?: Artifact
}

export interface ArtifactRouteOptions {
  readonly auth?: ArtifactRouteAuth
  /** Host root for sandbox-published outbox artifacts (`storageRef` starts with `outbox/`). */
  readonly artifactFilesRoot?: string
  /** Required for connector-scoped requests; owner requests are always authorized. */
  readonly authorize?: (input: ArtifactRouteAuthorizationInput) => Promise<boolean> | boolean
}

async function connectorAuthorized(
  options: ArtifactRouteOptions,
  input: ArtifactRouteAuthorizationInput,
): Promise<boolean> {
  if (options.auth?.kind !== 'connector') return true
  if (options.authorize === undefined) return false
  return await options.authorize(input)
}

/** RFC 5987 percent-encoding for a UTF-8 filename parameter. */
function encodeRfc5987(value: string): string {
  let wellFormed = value
  try {
    encodeURIComponent(value)
  } catch {
    // Lone surrogate code units cannot be encoded as UTF-8; keep the header valid.
    wellFormed = value.replace(/[\uD800-\uDFFF]/g, '_')
  }
  return encodeURIComponent(wellFormed).replace(
    /[!'()*]/g,
    char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

/**
 * Build an ASCII-only Content-Disposition header. Node rejects header values
 * above U+00FF, so non-ASCII filenames must use the RFC 5987 `filename*`
 * parameter instead of being embedded raw.
 */
function contentDispositionFor(fileName: string): string {
  const fallback = fileName
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_')
    .trim()
  if (fallback === fileName && fallback !== '') {
    return `attachment; filename="${fallback}"`
  }
  return `attachment; filename="${fallback === '' ? 'artifact' : fallback}"; filename*=UTF-8''${encodeRfc5987(fileName)}`
}

function resolveArtifactPath(
  storageRef: string,
  artifactRoot: string | undefined,
  artifactFilesRoot: string | undefined,
): { readonly root: string; readonly filePath: string } | undefined {
  const normalized = storageRef.replace(/\\/g, '/')
  if (normalized.trim() === '' || isAbsolute(normalized)) return undefined
  const root = normalized.startsWith('outbox/') ? artifactFilesRoot : artifactRoot
  if (root === undefined || root.trim() === '') return undefined
  const resolvedRoot = resolve(root)
  const filePath = resolve(resolvedRoot, normalized)
  const rel = relative(resolvedRoot, filePath)
  if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${'/'}`) || rel.startsWith(`..${'\\'}`)) return undefined
  return { root: resolvedRoot, filePath }
}

export async function handleArtifactRoutes(
  context: RouteContext,
  artifacts: ArtifactRepository | undefined,
  artifactRoot: string | undefined,
  options: ArtifactRouteOptions = {},
): Promise<boolean> {
  const { request, response, url } = context
  if (request.method === 'GET' && url.pathname === '/v1/artifacts') {
    if (artifacts === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'artifact store is not configured')))
      return true
    }
    const taskId = url.searchParams.get('taskId')?.trim() ?? ''
    if (taskId === '') {
      jsonWrite(response, 400, resultErr(sheError('invalid_request', 'taskId query parameter is required')))
      return true
    }
    if (!(await connectorAuthorized(options, { taskId }))) {
      jsonWrite(response, 403, resultErr(sheError('forbidden', 'connector is not authorized to access artifacts for this task')))
      return true
    }
    const values: ArtifactListItem[] = (await artifacts.listByTask(taskId)).map(artifact => ({
      id: artifact.id,
      fileName: artifact.fileName,
      bytes: artifact.bytes,
      sha256: artifact.sha256,
      taskId: artifact.taskId,
      downloadPath: `/v1/artifacts/${encodeURIComponent(artifact.id)}/download`,
    }))
    jsonWrite(response, 200, resultOk(values))
    return true
  }

  if (request.method === 'GET' && /^\/v1\/artifacts\/[^/]+\/download$/.test(url.pathname)) {
    if (artifacts === undefined || (artifactRoot === undefined && options.artifactFilesRoot === undefined)) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'artifact download is not configured')))
      return true
    }
    const artifactId = decodeURIComponent(url.pathname.split('/')[3] ?? '')
    const artifact = await artifacts.get(artifactId)
    if (artifact === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', `artifact not found: ${artifactId}`)))
      return true
    }
    if (!(await connectorAuthorized(options, { taskId: artifact.taskId, artifact }))) {
      jsonWrite(response, 403, resultErr(sheError('forbidden', 'connector is not authorized to download this artifact')))
      return true
    }
    const resolved = resolveArtifactPath(artifact.storageRef, artifactRoot, options.artifactFilesRoot)
    if (resolved === undefined) {
      jsonWrite(response, 403, resultErr(sheError('forbidden', 'artifact storage path escapes the workspace')))
      return true
    }
    let bytes: Buffer
    try {
      bytes = await readFile(resolved.filePath)
    } catch {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'artifact file is missing')))
      return true
    }
    response.writeHead(200, {
      'content-type': mediaTypeForFileName(artifact.fileName),
      'content-length': bytes.byteLength,
      'content-disposition': contentDispositionFor(artifact.fileName),
      'cache-control': 'no-store',
    })
    response.end(bytes)
    return true
  }

  return false
}
