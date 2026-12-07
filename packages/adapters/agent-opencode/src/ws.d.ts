declare module 'ws' {
  export interface ClientOptions {
    readonly headers?: Readonly<Record<string, string>>
    readonly createConnection?: (...args: unknown[]) => unknown
  }
  export class WebSocket {
    constructor(url: string, options?: ClientOptions)
    readonly readyState: number
    send(data: string): void
    close(code?: number): void
    addEventListener(type: 'message', listener: (event: { readonly data?: unknown }) => void): void
    addEventListener(type: 'close', listener: () => void): void
  }
}
