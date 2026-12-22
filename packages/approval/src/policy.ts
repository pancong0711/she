/** Permission policy: default-allow for known low-risk actions, hard-deny critical actions. */

import { isAbsolute, normalize, relative, resolve, sep } from 'node:path'
import type { ApprovalPolicyView, ApprovalRisk } from './types.js'

export const PERMISSION_POLICY_VERSION = '2026-12-10.v1'

export type PermissionActionKind =
  | 'shell'
  | 'file-read'
  | 'file-write'
  | 'network'
  | 'mcp-tool'
  | 'unknown'

export interface PermissionAction {
  readonly kind: PermissionActionKind
  readonly toolName: string
  readonly command?: string
  readonly path?: string
  readonly hosts?: readonly string[]
  readonly detail?: string
  readonly mcpServer?: string
  readonly mcpTool?: string
}

export interface PermissionPolicyInput {
  readonly action: PermissionAction
  readonly workspaceRoots?: readonly string[]
}

export interface PermissionEvaluation extends ApprovalPolicyView {
  readonly risk: ApprovalRisk
}

const PRIVILEGE_TOKENS = new Set(['sudo', 'su', 'pkexec', 'doas', 'setcap', 'mount', 'nsenter', 'unshare'])
const DENIED_TOOLS = new Set(['webfetch', 'websearch', 'subagent', 'task'])
const SENSITIVE_BASENAMES = new Set(['.env', '.env.local', '.pem', '.key'])
const SENSITIVE_SUFFIXES = ['.env', '.pem', '.key']
const SAFE_SHELL_COMMANDS = new Set([
  'pwd',
  'ls',
  'cat',
  'head',
  'tail',
  'grep',
  'rg',
  'find',
  'wc',
  'file',
  'stat',
  'git',
  'npm',
  'pnpm',
  'node',
])
const SHELL_META = /[;&|<>`$()]/

function tokens(command: string): readonly string[] {
  return command
    .trim()
    .split(/\s+/)
    .map(token => token.replace(/^['"]|['"]$/g, ''))
    .filter(token => token !== '')
}

function shellCommandEvaluation(command: string): PermissionEvaluation | undefined {
  const trimmed = command.trim()
  if (trimmed === '') return undefined
  const parts = tokens(trimmed)
  const first = parts[0]
  if (first === undefined) return undefined

  if (/\.(?:env(?:\.[^\s]*)?|pem|key)(?:\s|$)/i.test(trimmed)) {
    return {
      decision: 'deny',
      risk: 'critical',
      ruleId: 'permission.deny.sensitive-file',
      reason: 'Shell command references credential-like files.',
      version: PERMISSION_POLICY_VERSION,
    }
  }
  if (parts.some(part => PRIVILEGE_TOKENS.has(part))) {
    return {
      decision: 'deny',
      risk: 'critical',
      ruleId: 'permission.deny.privilege-escalation',
      reason: 'Privilege-escalation or host-namespace command is not allowed.',
      version: PERMISSION_POLICY_VERSION,
    }
  }
  if (/\brm\s+(?:-[A-Za-z]*r[A-Za-z]*f|-[A-Za-z]*f[A-Za-z]*r)\b/.test(trimmed) || /\brm\s+-rf\b/.test(trimmed)) {
    return {
      decision: 'deny',
      risk: 'critical',
      ruleId: 'permission.deny.destructive-rm',
      reason: 'Recursive forced deletion is not allowed.',
      version: PERMISSION_POLICY_VERSION,
    }
  }
  if (/\bgit\s+(commit|push|merge|reset\s+--hard|clean)\b/.test(trimmed)) {
    return {
      decision: 'deny',
      risk: 'high',
      ruleId: 'permission.deny.dangerous-git',
      reason: 'History-changing or remote git operations require a separate workflow.',
      version: PERMISSION_POLICY_VERSION,
    }
  }
  if (/\b(?:npm|pnpm|yarn)\s+(?:install|i|add)\b/.test(trimmed)) {
    return {
      decision: 'deny',
      risk: 'high',
      ruleId: 'permission.deny.package-install',
      reason: 'Package installation is not allowed by the default permission baseline.',
      version: PERMISSION_POLICY_VERSION,
    }
  }
  if (first === 'git') {
    const sub = parts[1]
    const unsafeBranch = sub === 'branch' && parts.some(part => part === '-d' || part === '-D' || part === '--delete')
    if (!unsafeBranch && (sub === 'status' || sub === 'diff' || sub === 'log' || sub === 'show' || sub === 'branch' || sub === 'rev-parse')) {
      return {
        decision: 'allow',
        risk: 'low',
        ruleId: 'permission.allow.safe-git-read',
        reason: 'Read-only git command.',
        version: PERMISSION_POLICY_VERSION,
      }
    }
    return {
      decision: 'ask',
      risk: 'medium',
      ruleId: 'permission.ask.git-other',
      reason: 'Git command is not in the read-only allowlist.',
      version: PERMISSION_POLICY_VERSION,
    }
  }
  if (first === 'npm' || first === 'pnpm' || first === 'node') {
    const sub = parts[1]
    if (sub === 'test' || sub === 'run' || sub === '--version' || sub === '-v') {
      return {
        decision: 'allow',
        risk: 'low',
        ruleId: 'permission.allow.build-or-test',
        reason: 'Known build/test command.',
        version: PERMISSION_POLICY_VERSION,
      }
    }
    return {
      decision: 'ask',
      risk: 'medium',
      ruleId: 'permission.ask.node-command',
      reason: 'Node package-manager command is not in the read-only allowlist.',
      version: PERMISSION_POLICY_VERSION,
    }
  }
  const unsafeFind = first === 'find' && parts.some(part => part === '-delete' || part === '-exec' || part === '-execdir')
  if (SAFE_SHELL_COMMANDS.has(first) && !SHELL_META.test(trimmed) && !unsafeFind) {
    return {
      decision: 'allow',
      risk: 'low',
      ruleId: 'permission.allow.safe-shell-read',
      reason: 'Known low-risk shell command.',
      version: PERMISSION_POLICY_VERSION,
    }
  }
  return undefined
}

function isSensitivePath(path: string): boolean {
  const normalized = normalize(path).toLowerCase()
  const base = normalized.split(/[\\/]/).at(-1) ?? normalized
  if (SENSITIVE_BASENAMES.has(base)) return true
  return SENSITIVE_SUFFIXES.some(suffix => base.endsWith(suffix))
}

function isOutsideWorkspace(path: string, roots: readonly string[]): boolean {
  if (!isAbsolute(path)) {
    if (roots.length === 0) return true
    const normalized = normalize(path)
    return normalized === '..' || normalized.startsWith(`..${sep}`)
  }
  if (roots.length === 0) return true
  const resolvedPath = resolve(path)
  return roots.every(root => {
    const rel = relative(resolve(root), resolvedPath)
    return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
  })
}

export class PermissionPolicy {
  evaluate(input: PermissionPolicyInput): PermissionEvaluation {
    const { action } = input
    const tool = action.toolName.toLowerCase()
    const roots = input.workspaceRoots ?? []

    // Shell actions may carry the command (or its display title) as toolName
    // when the harness does not expose a stable tool name. Do not confuse a
    // shell command such as `task` with a denied non-shell tool.
    if (action.kind !== 'shell' && DENIED_TOOLS.has(tool)) {
      return {
        decision: 'deny',
        risk: 'high',
        ruleId: 'permission.deny.tool',
        reason: `Tool is not allowed by the default permission baseline: ${action.toolName}`,
        version: PERMISSION_POLICY_VERSION,
      }
    }

    const command = action.command?.trim()
    if (action.kind === 'shell' || (action.kind === 'unknown' && command !== undefined && command !== '')) {
      if (command === undefined || command === '') {
        return {
          decision: 'ask',
          risk: 'high',
          ruleId: 'permission.ask.shell-command-unavailable',
          reason: 'Shell command text is unavailable; cannot evaluate command risk.',
          version: PERMISSION_POLICY_VERSION,
        }
      }
      const shell = shellCommandEvaluation(command)
      if (shell !== undefined) return shell
      return {
        decision: 'ask',
        risk: 'medium',
        ruleId: 'permission.ask.shell-unknown',
        reason: 'Shell command is not recognized as low-risk.',
        version: PERMISSION_POLICY_VERSION,
      }
    }

    if (action.kind === 'file-read' || action.kind === 'file-write') {
      const path = action.path
      if (path === undefined || path.trim() === '') {
        return {
          decision: 'ask',
          risk: 'medium',
          ruleId: 'permission.ask.file-unknown',
          reason: 'File path is missing or ambiguous.',
          version: PERMISSION_POLICY_VERSION,
        }
      }
      if (isSensitivePath(path)) {
        return {
          decision: 'deny',
          risk: 'critical',
          ruleId: 'permission.deny.sensitive-file',
          reason: 'Reading or writing credential-like files is not allowed.',
          version: PERMISSION_POLICY_VERSION,
        }
      }
      if (isOutsideWorkspace(path, roots)) {
        return {
          decision: 'deny',
          risk: 'high',
          ruleId: 'permission.deny.outside-workspace',
          reason: 'File access is outside the allowed workspace roots.',
          version: PERMISSION_POLICY_VERSION,
        }
      }
      if (action.kind === 'file-read') {
        return {
          decision: 'allow',
          risk: 'low',
          ruleId: 'permission.allow.workspace-read',
          reason: 'Read-only access inside the workspace.',
          version: PERMISSION_POLICY_VERSION,
        }
      }
      return {
        decision: 'allow',
        risk: 'low',
        ruleId: 'permission.allow.workspace-write',
        reason: 'Workspace write is allowed by the default permission baseline.',
        version: PERMISSION_POLICY_VERSION,
      }
    }

    if (action.kind === 'network') {
      return {
        decision: 'deny',
        risk: 'high',
        ruleId: 'permission.deny.network',
        reason: 'Network access is not allowed by the default permission baseline.',
        version: PERMISSION_POLICY_VERSION,
      }
    }

    if (action.kind === 'mcp-tool') {
      const tool = action.toolName.trim().toLowerCase()
      const server = action.mcpServer?.trim().toLowerCase()
      const trustedTeamMcp = server === 'she_team' || /^mcp__she_team(?:__|[./])/.test(tool)
      if (trustedTeamMcp) {
        return {
          decision: 'allow',
          risk: 'low',
          ruleId: 'permission.allow.team-mcp',
          reason: 'Trusted SHE Team MCP tool; TeamToolService still enforces role and session authorization.',
          version: PERMISSION_POLICY_VERSION,
        }
      }
      return {
        decision: 'ask',
        risk: 'medium',
        ruleId: 'permission.ask.mcp-tool',
        reason: 'External or unknown MCP tool requires explicit approval.',
        version: PERMISSION_POLICY_VERSION,
      }
    }

    return {
      decision: 'ask',
      risk: 'high',
      ruleId: 'permission.ask.unknown-tool',
      reason: 'Unknown tool or action kind requires explicit approval.',
      version: PERMISSION_POLICY_VERSION,
    }
  }
}
