/** Local HTTP MCP server used by dsh ACP sessions for SHE Flat Team tools. */

import { TeamMcpServer, type SheTeamToolName } from '@she/agent-runtime'

export type DshTeamToolName = SheTeamToolName

export interface DshTeamMcpServerOptions {
  /** Validate the per-session bearer token before dispatching any tool call. */
  readonly authenticate: (sessionToken: string) => boolean
  /** Route a tool call to the active prompt bound to this session token. */
  readonly callTool: (
    sessionToken: string,
    toolName: DshTeamToolName,
    input: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>
}

/** dsh-compatible MCP facade over the shared session-scoped Team MCP server. */
export class DshTeamMcpServer extends TeamMcpServer {
  constructor(options: DshTeamMcpServerOptions) {
    super({
      requireAuthentication: true,
      allowDelete: true,
      mcpSessionId: 'she-team-local',
      authenticate: context => context.sessionToken !== undefined && options.authenticate(context.sessionToken)
        ? { sessionToken: context.sessionToken }
        : undefined,
      callTool: async (toolName, input, context) => {
        if (context.sessionToken === undefined) throw new Error('dsh team MCP request has no session token')
        return await options.callTool(context.sessionToken, toolName, input)
      },
    })
  }
}
