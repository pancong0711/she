/** Compatibility MCP facade for Kimi Code ACP sessions (shared implementation). */

import type { SheTeamToolName } from '@she/agent-runtime'
import { SessionTeamMcpServer } from '@she/agent-runtime'

export type KimiTeamToolName = SheTeamToolName

export interface KimiTeamMcpServerOptions {
  readonly authenticate: (sessionToken: string) => boolean
  readonly callTool: (
    sessionToken: string,
    toolName: KimiTeamToolName,
    input: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>
}

export class KimiTeamMcpServer extends SessionTeamMcpServer {
  constructor(options: KimiTeamMcpServerOptions) {
    super({
      backend: {
        hasTeamToolToken: options.authenticate,
        callTeamTool: async (token, toolName, input) => await options.callTool(token, toolName, input),
      },
      label: 'Kimi',
    })
  }
}
