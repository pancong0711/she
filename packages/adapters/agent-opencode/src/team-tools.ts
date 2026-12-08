/** OpenCode client-MCP descriptors for host-mediated SHE Team/A2A tools. */

import { SHE_TEAM_TOOL_DEFINITIONS, type SheTeamToolName } from '@she/agent-runtime'
import type { OpenCodeClientMcpTool, OpenCodeClientMcpToolResult } from './client-mcp.js'
import { textToolResult } from './client-mcp.js'

export function createOpenCodeTeamTools(context: {
  readonly requestTool: (toolName: SheTeamToolName, input: Readonly<Record<string, unknown>>, sessionID?: string) => Promise<unknown>
}): readonly OpenCodeClientMcpTool[] {
  return SHE_TEAM_TOOL_DEFINITIONS.map(tool => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    handler: async (args, toolContext): Promise<OpenCodeClientMcpToolResult> => {
      try {
        return textToolResult(await context.requestTool(tool.name, args, toolContext.sessionID))
      } catch (error) {
        return textToolResult(error instanceof Error ? error.message : String(error), true)
      }
    },
  }))
}
