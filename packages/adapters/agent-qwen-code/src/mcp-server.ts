/** Local HTTP MCP server used by Qwen Code 0 daemon/ACP sessions for Flat Team tools. */

import { TeamMcpServer, type SheTeamToolName } from '@she/agent-runtime'

export type QwenTeamToolName = SheTeamToolName

export interface QwenTeamMcpServerOptions {
  readonly callTool: (
    toolName: QwenTeamToolName,
    input: Readonly<Record<string, unknown>>,
    sessionToken?: string,
  ) => Promise<unknown>
  /** Optional static bearer token required on every MCP request. */
  readonly authToken?: string
  /** Optional dynamic token validator for session-scoped MCP routing. */
  readonly authenticate?: (sessionToken: string) => boolean
}

/** Qwen-compatible MCP facade over the shared session-scoped Team MCP server. */
export class QwenTeamMcpServer extends TeamMcpServer {
  constructor(options: QwenTeamMcpServerOptions) {
    const hasAuthentication = (options.authToken !== undefined && options.authToken !== '')
      || options.authenticate !== undefined
    super({
      ...(options.authToken === undefined ? {} : { authToken: options.authToken }),
      ...(options.authenticate === undefined
        ? {}
        : { authenticate: context => context.sessionToken !== undefined && options.authenticate?.(context.sessionToken) === true
            ? { sessionToken: context.sessionToken }
            : undefined }),
      requireAuthentication: hasAuthentication,
      allowQueryToken: true,
      mcpSessionId: 'she-team-local',
      callTool: async (toolName, input, context) => await options.callTool(toolName, input, context.sessionToken),
    })
  }
}
