/** Read-only artifact metadata and download routes. */

import { readFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import type { ArtifactRepository } from '@she/core'
import type { ArtifactListItem } from '@she/protocol'
import { sheError } from '@she/protocol'
import { jsonWrite, resultErr, resultOk } from '../http/respond.js'
import type { RouteContext } from './types.js'

export async function handleArtifactRoutes(
  context: RouteContext,
  artifacts: ArtifactRepository | undefined,
  artifactRoot: string | undefined,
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
    if (artifacts === undefined || artifactRoot === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'artifact download is not configured')))
      return true
    }
    const artifactId = decodeURIComponent(url.pathname.split('/')[3] ?? '')
    const artifact = await artifacts.get(artifactId)
    if (artifact === undefined) {
      jsonWrite(response, 404, resultErr(sheError('not_found', `artifact not found: ${artifactId}`)))
      return true
    }
    const storageRef = artifact.storageRef.replace(/\\/g, '/')
    const filePath = resolve(artifactRoot, storageRef)
    const rel = relative(resolve(artifactRoot), filePath)
    if (isAbsolute(storageRef) || rel.startsWith('..') || isAbsolute(rel)) {
      jsonWrite(response, 403, resultErr(sheError('forbidden', 'artifact storage path escapes the workspace')))
      return true
    }
    try {
      const bytes = await readFile(filePath)
      response.writeHead(200, {
        'content-type': 'text/markdown; charset=utf-8',
        'content-length': bytes.byteLength,
        'content-disposition': `attachment; filename="${artifact.fileName.replace(/["\\\r\n]/g, '_')}"`,
        'cache-control': 'no-store',
      })
      response.end(bytes)
    } catch {
      jsonWrite(response, 404, resultErr(sheError('not_found', 'artifact file is missing')))
    }
    return true
  }

  return false
}
