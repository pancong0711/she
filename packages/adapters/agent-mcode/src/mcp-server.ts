/** Compatibility MCP facade for MiniMax Code ACP sessions (shared implementation). */

import type { SheTeamToolName } from '@she/agent-runtime'
import { SessionTeamMcpServer } from '@she/agent-runtime'

export type McodeTeamToolName = SheTeamToolName

export interface McodeTeamMcpServerOptions {
  readonly authenticate: (sessionToken: string) => boolean
  readonly callTool: (
    sessionToken: string,
    toolName: McodeTeamToolName,
    input: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>
}

export class McodeTeamMcpServer extends SessionTeamMcpServer {
  constructor(options: McodeTeamMcpServerOptions) {
    super({
      backend: {
        hasTeamToolToken: options.authenticate,
        callTeamTool: async (token, toolName, input) => await options.callTool(token, toolName, input),
      },
      label: 'MCode',
    })
  }
}
