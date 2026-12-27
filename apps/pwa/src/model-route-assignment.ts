/** Build the broker rebind payload from the editable Provider Route metadata. */

import type { SandboxModelProxyAssignmentRequest } from '@she/protocol'
import type { HostCredentialMetadata } from './api/companion'

/**
 * A provider route is the source of truth for its credential assignment.
 *
 * Omitting `allowedModels` / `upstreamHeaders` preserves old capability state,
 * while the broker uses `null` as an explicit clear. Do not reuse the previous
 * capability's route fields here: after a route edit that would leave the
 * sandbox on the old Base URL and silently drop a newly configured
 * `x-opencode-session` header.
 */
export function providerRouteAssignment(credential: HostCredentialMetadata): SandboxModelProxyAssignmentRequest {
  const route = credential.modelRoute
  if (route === undefined) {
    return { provider: credential.provider, credentialId: credential.id }
  }
  const baseUrl = route.baseUrl?.trim() ?? ''
  if (baseUrl === '') {
    throw new Error(`Provider Route “${credential.id}” 还没有 Base URL。请先配置并保存 Base URL。`)
  }
  const catalogModels = (route.models ?? []).map(model => model.id)
  const allowedModels = route.allowedModels !== undefined && route.allowedModels.length > 0
    ? [...route.allowedModels]
    : catalogModels.length > 0
      ? catalogModels
      : null
  const headers = route.upstreamHeaders === undefined
    ? null
    : Object.keys(route.upstreamHeaders).length === 0 ? null : { ...route.upstreamHeaders }
  const models = route.models === undefined || route.models.length === 0
    ? null
    : route.models.map(model => ({
        id: model.id,
        ...(model.name === undefined ? {} : { name: model.name }),
        ...(model.efforts === undefined ? {} : { efforts: [...model.efforts] }),
      }))
  return {
    provider: credential.provider,
    credentialId: credential.id,
    upstreamBaseUrl: baseUrl,
    allowedModels,
    models,
    upstreamHeaders: headers,
    apiProtocols: route.apiProtocols === undefined ? null : [...route.apiProtocols],
    authMode: route.authMode === undefined ? null : route.authMode,
  }
}

/** Route views are present for both single- and multi-route sandboxes. */
export function hasMultipleProviderRoutes(routes: readonly unknown[] | undefined): boolean {
  return (routes?.length ?? 0) > 1
}
