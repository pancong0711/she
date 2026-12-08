/** WebSocket implementation for OpenCode agent HTTP tunnels carried over a host Unix socket. */

import { createConnection } from 'node:net'
import { WebSocket as WsWebSocket } from 'ws'
import type { OpenCodeWebSocketConstructor } from './client-mcp.js'

export function createUnixSocketWebSocketConstructor(socketPath: string): OpenCodeWebSocketConstructor {
  return class UnixSocketWebSocket extends WsWebSocket {
    constructor(url: string, init?: unknown) {
      const options = typeof init === 'object' && init !== null ? init as { readonly headers?: Readonly<Record<string, string>> } : {}
      super(url, {
        ...(options.headers === undefined ? {} : { headers: options.headers }),
        createConnection: () => createConnection({ path: socketPath }),
      })
    }
  }
}
