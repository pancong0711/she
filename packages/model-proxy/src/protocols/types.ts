/** Shared contracts for host model-proxy wire-protocol adapters. */

import type { Transform } from 'node:stream'
import type { ModelProxyApiProtocol } from '@she/protocol'

export interface ModelProxyAdapterRequestContext {
  readonly pathname: string
  readonly provider: string
  readonly upstreamBaseUrl: string
  readonly method: string | undefined
}

export interface ModelProxyAdapterResponseContext {
  readonly upstreamIsSse: boolean
  readonly upstreamContentType: string
}

export interface ModelProxyPreparedRequest {
  /** Request path to send to the upstream after protocol adaptation. */
  readonly pathname: string
  /** Request body to send to the upstream after protocol adaptation. */
  readonly body: Buffer
  /** Content type of the response delivered to the sandbox agent. */
  readonly responseContentType: (context: ModelProxyAdapterResponseContext) => string
  /** Streaming response translator from the upstream wire format to the client format. */
  readonly createResponseTransform: (context: ModelProxyAdapterResponseContext) => Transform
}

export interface ModelProxyProtocolAdapter {
  readonly clientProtocol: ModelProxyApiProtocol
  readonly upstreamProtocol: ModelProxyApiProtocol
  readonly matchesRequest: (context: ModelProxyAdapterRequestContext) => boolean
  readonly prepareRequest: (
    body: Buffer,
    context: ModelProxyAdapterRequestContext,
  ) => ModelProxyPreparedRequest | undefined
}
