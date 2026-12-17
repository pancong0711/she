/** Compatibility MCP facade for dsh ACP sessions (shared implementation). */

import type { SheTeamToolName } from '@she/agent-runtime'
import { SessionTeamMcpServer } from '@she/agent-runtime'

export type DshTeamToolName = SheTeamToolName

export interface DshTeamMcpServerOptions {
  readonly authenticate: (sessionToken: string) => boolean
  readonly callTool: (
    sessionToken: string,
    toolName: DshTeamToolName,
    input: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>
}

/** Backwards-compatible alias over the shared SessionTeamMcpServer. */
export class DshTeamMcpServer extends SessionTeamMcpServer {
  constructor(options: DshTeamMcpServerOptions) {
    super({
      backend: {
        hasTeamToolToken: options.authenticate,
        callTeamTool: async (token, toolName, input) => await options.callTool(token, toolName, input),
      },
      label: 'dsh',
    })
  }
}
