/** Single registration point for sandbox AgentRuntime drivers. */

import type { SandboxAgentRuntimeDriver } from './driver.js'
import { ClaudeCodeSandboxDriver } from './claude-code-driver.js'
import { CodexSandboxDriver } from './codex-driver.js'
import { DshSandboxDriver } from './dsh-driver.js'
import { KimiSandboxDriver } from './kimi-driver.js'
import { McodeSandboxDriver } from './mcode-driver.js'
import { OpenCodeSandboxDriver } from './opencode-driver.js'
import { QoderSandboxDriver } from './qoder-driver.js'
import { QwenCode0SidecarSandboxDriver } from './qwen-code0-driver.js'
import { QwenCodeSandboxDriver } from './qwen-code-driver.js'

/** Kinds whose runtime itself exposes host-mediated Team MCP tools. */
export const HOST_MEDIATED_TEAM_TOOL_KINDS: ReadonlySet<string> = new Set([
  'opencode',
  'qwen-code-0',
  'kimi',
  'mcode',
  'claude-code',
  'codex',
  'qoder',
])

export function createSandboxRuntimeDrivers(): readonly SandboxAgentRuntimeDriver[] {
  return [
    new OpenCodeSandboxDriver(),
    new QwenCodeSandboxDriver(),
    new QwenCode0SidecarSandboxDriver(),
    new DshSandboxDriver(),
    new KimiSandboxDriver(),
    new McodeSandboxDriver(),
    new ClaudeCodeSandboxDriver(),
    new CodexSandboxDriver(),
    new QoderSandboxDriver(),
  ]
}
