/** Local HTTP MCP server used by OpenCode remote-MCP registration for SHE Team tools. */

import { TeamMcpServer, type SheTeamToolName } from '@she/agent-runtime'

export type OpenCodeTeamToolName = SheTeamToolName

export interface OpenCodeTeamMcpServerOptions {
  readonly callTool: (
    toolName: OpenCodeTeamToolName,
    input: Readonly<Record<string, unknown>>,
    sessionID: string | undefined,
  ) => Promise<unknown>
  readonly authToken?: string
}

const SESSION_ID_META_KEY = 'ai.opencode/sessionID'

/** OpenCode-compatible MCP facade over the shared Team MCP server. */
export class OpenCodeTeamMcpServer extends TeamMcpServer {
  constructor(options: OpenCodeTeamMcpServerOptions) {
    super({
      ...(options.authToken === undefined ? {} : { authToken: options.authToken }),
      requireAuthentication: options.authToken !== undefined && options.authToken !== '',
      allowDelete: true,
      mcpSessionId: 'she-opencode-team-local',
      callTool: async (toolName, input, context) => {
        const sessionID = typeof context.metadata?.[SESSION_ID_META_KEY] === 'string'
          ? context.metadata[SESSION_ID_META_KEY] as string
          : undefined
        return await options.callTool(toolName, input, sessionID)
      },
    })
  }
}
