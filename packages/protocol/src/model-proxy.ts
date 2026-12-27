/** Shared model-proxy protocol compatibility and adaptation policy. */

import type { ModelProxyApiProtocol } from './sandbox.js'

/**
 * One protocol adaptation the host model proxy is able to perform.
 *
 * `clientProtocol` is what an agent runtime speaks to the proxy; `upstreamProtocol`
 * is what the Provider Route itself supports natively. Agents can therefore use
 * an upstream route whose wire protocol is adapted by the host proxy instead of
 * being limited to byte-for-byte passthrough routes.
 */
export interface ModelProxyProtocolAdaptation {
  readonly clientProtocol: ModelProxyApiProtocol
  readonly upstreamProtocol: ModelProxyApiProtocol
}

/**
 * Supported adaptation directions. Keep this list synchronized with the
 * implementations registered in `packages/model-proxy/src/protocols/registry.ts`.
 */
export const MODEL_PROXY_PROTOCOL_ADAPTATIONS = [
  { clientProtocol: 'openai-responses', upstreamProtocol: 'openai-chat' },
] as const satisfies readonly ModelProxyProtocolAdaptation[]

export function modelProxyProtocolAdaptationFor(
  clientProtocol: ModelProxyApiProtocol,
  upstreamProtocols: readonly ModelProxyApiProtocol[] | undefined,
): ModelProxyProtocolAdaptation | undefined {
  if (upstreamProtocols === undefined) return undefined
  for (const upstreamProtocol of upstreamProtocols) {
    const adaptation = MODEL_PROXY_PROTOCOL_ADAPTATIONS.find(item =>
      item.clientProtocol === clientProtocol && item.upstreamProtocol === upstreamProtocol)
    if (adaptation !== undefined) return adaptation
  }
  return undefined
}

/**
 * A route without explicit protocol metadata keeps historical passthrough
 * behavior. Once protocols are declared, a required agent protocol is usable
 * either natively or through a registered host-proxy adaptation.
 */
export function modelProxyRouteSupportsClientProtocol(
  apiProtocols: readonly ModelProxyApiProtocol[] | undefined,
  clientProtocol: ModelProxyApiProtocol,
): boolean {
  if (apiProtocols === undefined) return true
  if (apiProtocols.includes(clientProtocol)) return true
  return modelProxyProtocolAdaptationFor(clientProtocol, apiProtocols) !== undefined
}

export function modelProxyRouteSupportsAnyClientProtocol(
  apiProtocols: readonly ModelProxyApiProtocol[] | undefined,
  clientProtocols: readonly ModelProxyApiProtocol[],
): boolean {
  return clientProtocols.some(protocol => modelProxyRouteSupportsClientProtocol(apiProtocols, protocol))
}
