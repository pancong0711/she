/** Shared route-context types for modular control-plane HTTP routes. */

import type { IncomingMessage, ServerResponse } from 'node:http'

export interface RouteContext {
  readonly request: IncomingMessage
  readonly response: ServerResponse
  readonly url: URL
  readonly readJson: () => Promise<unknown>
}
