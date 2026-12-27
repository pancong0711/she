/** Protocol inference and adapter selection for the host model proxy. */

import {
  modelProxyProtocolAdaptationFor,
  type ModelProxyApiProtocol,
} from '@she/protocol'
import { OPENAI_RESPONSES_TO_CHAT_ADAPTER } from './openai-responses-chat/index.js'
import type { ModelProxyProtocolAdapter } from './types.js'

const ADAPTERS: readonly ModelProxyProtocolAdapter[] = [
  OPENAI_RESPONSES_TO_CHAT_ADAPTER,
]

const ADAPTER_BY_PAIR = new Map<string, ModelProxyProtocolAdapter>(
  ADAPTERS.map(adapter => [`${adapter.clientProtocol}->${adapter.upstreamProtocol}`, adapter]),
)

/** Infer the protocol a sandbox agent used when calling the proxy. */
export function modelProxyClientProtocolForPath(pathname: string): ModelProxyApiProtocol | undefined {
  if (pathname.endsWith('/responses')) return 'openai-responses'
  if (pathname.endsWith('/chat/completions')) return 'openai-chat'
  if (pathname.endsWith('/messages')) return 'anthropic-messages'
  return undefined
}

/**
 * Select a host-side adapter only when the route does not natively speak the
 * client protocol. Routes that support the client protocol directly continue
 * to receive byte-for-byte passthrough behavior.
 */
export function selectModelProxyProtocolAdapter(
  clientProtocol: ModelProxyApiProtocol,
  upstreamProtocols: readonly ModelProxyApiProtocol[] | undefined,
): ModelProxyProtocolAdapter | undefined {
  if (upstreamProtocols === undefined || upstreamProtocols.includes(clientProtocol)) return undefined
  for (const upstreamProtocol of upstreamProtocols) {
    if (modelProxyProtocolAdaptationFor(clientProtocol, [upstreamProtocol]) === undefined) continue
    const adapter = ADAPTER_BY_PAIR.get(`${clientProtocol}->${upstreamProtocol}`)
    if (adapter !== undefined) return adapter
  }
  return undefined
}
