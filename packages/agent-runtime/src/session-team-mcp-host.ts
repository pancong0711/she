/** Shared session-scoped loopback Team MCP server and host lifecycle. */

import { TeamMcpServer, type TeamMcpToolContext } from './team-mcp-server.js'
import type { SheTeamToolName } from './team-tool-definitions.js'
import type { SessionTeamToolBackend } from './acp-session-backend.js'

export interface SessionTeamMcpServerOptions {
  readonly backend: {
    hasTeamToolToken(token: string): boolean
    callTeamTool(token: string, toolName: SheTeamToolName, input: Readonly<Record<string, unknown>>): Promise<unknown>
    /** Optional per-token Team MCP allowlist; undefined preserves all tools. */
    teamToolsForToken?(token: string): readonly SheTeamToolName[] | undefined
  }
  /** Optional label used in error messages. */
  readonly label?: string
  /** Accept `?token=` as fallback. ACP paths must keep this disabled. */
  readonly allowQueryToken?: boolean
  /** Fixed token for legacy daemon compatibility. */
  readonly authToken?: string
}

/** TeamMcpServer wired to a SessionTeamToolBackend, authenticating per-session tokens. */
export class SessionTeamMcpServer extends TeamMcpServer {
  constructor(options: SessionTeamMcpServerOptions) {
    const label = options.label ?? 'ACP'
    const fixedToken = options.authToken
    super({
      requireAuthentication: true,
      mcpSessionId: 'she-team-local',
      toolNamesFor: authentication => authentication.sessionToken === undefined
        ? undefined
        : options.backend.teamToolsForToken?.(authentication.sessionToken),
      ...(options.allowQueryToken === true ? { allowQueryToken: true } : {}),
      ...(fixedToken === undefined || fixedToken === '' ? {} : { authToken: fixedToken }),
      ...(fixedToken !== undefined && fixedToken !== ''
        ? {}
        : {
            authenticate: context => context.sessionToken !== undefined && options.backend.hasTeamToolToken(context.sessionToken)
              ? { sessionToken: context.sessionToken }
              : undefined,
          }),
      callTool: async (toolName: SheTeamToolName, input: Readonly<Record<string, unknown>>, context: TeamMcpToolContext) => {
        if (context.sessionToken === undefined) throw new Error(`${label} team MCP request has no session token`)
        return await options.backend.callTeamTool(context.sessionToken, toolName, input)
      },
    })
  }
}

export interface SessionTeamMcpHostOptions {
  readonly backend: SessionTeamToolBackend
  readonly label?: string
  readonly allowQueryToken?: boolean
  /** Optional override for tests; default binds 127.0.0.1:0. */
  readonly host?: string
  readonly port?: number
}

/** Owns the loopback Team MCP server for one runtime sidecar. */
export class SessionTeamMcpHost {
  private readonly options: SessionTeamMcpHostOptions
  private server: SessionTeamMcpServer | undefined

  constructor(options: SessionTeamMcpHostOptions) {
    this.options = options
  }

  async start(): Promise<{ readonly endpoint: string }> {
    if (this.server !== undefined) throw new Error('session Team MCP host is already running')
    const server = new SessionTeamMcpServer({
      backend: this.options.backend,
      ...(this.options.label === undefined ? {} : { label: this.options.label }),
      ...(this.options.allowQueryToken === true ? { allowQueryToken: true } : {}),
    })
    const started = await server.start(this.options.host ?? '127.0.0.1', this.options.port ?? 0)
    this.server = server
    this.options.backend.setTeamMcpServerUrl(started.endpoint)
    return started
  }

  async close(): Promise<void> {
    const server = this.server
    this.server = undefined
    this.options.backend.setTeamMcpServerUrl(undefined)
    if (server === undefined) return
    await server.close()
  }
}
