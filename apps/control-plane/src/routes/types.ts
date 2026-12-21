/** Shared route-context types for modular control-plane HTTP routes. */

import type { IncomingMessage, ServerResponse } from 'node:http'

/** Authenticated control-plane principal attached by the HTTP server. */
export interface ControlPlaneAuthContext {
  readonly kind: 'owner' | 'connector'
  readonly connectorId?: string
  readonly principalId?: string
}

export interface RouteContext {
  readonly request: IncomingMessage
  readonly response: ServerResponse
  readonly url: URL
  readonly readJson: () => Promise<unknown>
}
