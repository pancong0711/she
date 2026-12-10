/** Resolve a Group's existing agent/sandbox workspace candidates into backup sources. */

import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { GroupBackupSourceKind } from '@she/protocol'
import type { BackupSourceInput } from './types.js'

export interface GroupWorkspaceCandidate {
  readonly id: string
  /** Groups this candidate is explicitly associated with. */
  readonly groupIds: readonly string[]
  readonly kind: GroupBackupSourceKind
  readonly workspacePath: string
  readonly logicalRoot: string
  readonly agentId?: string
  readonly agentSessionId?: string
  readonly taskId?: string
  readonly sandboxName?: string
  readonly readOnly?: boolean
}

export interface ResolveGroupWorkspaceSourcesInput {
  readonly groupId: string
  readonly leaderAgentId?: string
  readonly candidates: readonly GroupWorkspaceCandidate[]
  /** Read-only workspaces are skipped unless the caller explicitly opts in. */
  readonly includeReadOnly?: boolean
}

export interface SkippedGroupWorkspaceSource {
  readonly candidateId: string
  readonly reason: string
}

export interface ResolvedGroupWorkspaceSources {
  readonly sources: readonly BackupSourceInput[]
  readonly skipped: readonly SkippedGroupWorkspaceSource[]
  readonly warnings: readonly string[]
}

function priority(kind: GroupBackupSourceKind): number {
  if (kind === 'leader-sandbox-workspace') return 0
  if (kind === 'agent-workspace') return 1
  return 2
}

async function stablePath(path: string): Promise<{ readonly realPath: string; readonly exists: boolean }> {
  const absolute = resolve(path)
  try {
    return { realPath: await realpath(absolute), exists: true }
  } catch {
    return { realPath: absolute, exists: false }
  }
}

function validateCandidate(candidate: GroupWorkspaceCandidate, groupId: string): string | undefined {
  if (candidate.id.trim() === '') return 'candidate id is empty'
  if (!candidate.groupIds.includes(groupId)) return 'candidate is not associated with the target group'
  if (candidate.workspacePath.trim() === '') return 'workspacePath is empty'
  if (candidate.logicalRoot.trim() === '') return 'logicalRoot is empty'
  if (candidate.kind === 'leader-sandbox-workspace' && candidate.agentId === undefined) return 'leader workspace candidate requires agentId'
  if (candidate.kind === 'task-sandbox-workspace' && candidate.taskId === undefined) return 'task workspace candidate requires taskId'
  return undefined
}

export async function resolveGroupWorkspaceSources(input: ResolveGroupWorkspaceSourcesInput): Promise<ResolvedGroupWorkspaceSources> {
  const groupId = input.groupId.trim()
  if (groupId === '') throw new Error('groupId must not be empty')
  const skipped: SkippedGroupWorkspaceSource[] = []
  const warnings: string[] = []
  const accepted: Array<{
    candidate: GroupWorkspaceCandidate
    source: BackupSourceInput
    realPath: string
    exists: boolean
  }> = []
  for (const candidate of input.candidates) {
    const reason = validateCandidate(candidate, groupId)
    if (reason !== undefined) {
      skipped.push({ candidateId: candidate.id, reason })
      continue
    }
    if (input.leaderAgentId !== undefined && candidate.kind === 'leader-sandbox-workspace' && candidate.agentId !== input.leaderAgentId) {
      skipped.push({ candidateId: candidate.id, reason: 'leader workspace belongs to a previous/other leader' })
      continue
    }
    if (candidate.readOnly === true && input.includeReadOnly !== true) {
      skipped.push({ candidateId: candidate.id, reason: 'read-only workspace is skipped by default' })
      continue
    }
    const stable = await stablePath(candidate.workspacePath)
    if (!stable.exists) warnings.push(`workspace source is currently missing: ${candidate.id}`)
    accepted.push({
      candidate,
      realPath: stable.realPath,
      exists: stable.exists,
      source: {
        id: candidate.id,
        kind: candidate.kind,
        rootPath: stable.realPath,
        logicalRoot: candidate.logicalRoot,
        ...(candidate.agentId === undefined ? {} : { agentId: candidate.agentId }),
        ...(candidate.agentSessionId === undefined ? {} : { agentSessionId: candidate.agentSessionId }),
        ...(candidate.taskId === undefined ? {} : { taskId: candidate.taskId }),
        ...(candidate.sandboxName === undefined ? {} : { sandboxName: candidate.sandboxName }),
      },
    })
  }
  accepted.sort((left, right) => priority(left.candidate.kind) - priority(right.candidate.kind) || left.candidate.id.localeCompare(right.candidate.id))
  const seenPaths = new Set<string>()
  const seenLogicalRoots = new Set<string>()
  const sources: BackupSourceInput[] = []
  for (const item of accepted) {
    if (seenPaths.has(item.realPath)) {
      skipped.push({ candidateId: item.candidate.id, reason: 'duplicate workspace path; a higher-priority source was already selected' })
      continue
    }
    if (seenLogicalRoots.has(item.source.logicalRoot)) {
      skipped.push({ candidateId: item.candidate.id, reason: 'duplicate logicalRoot' })
      continue
    }
    seenPaths.add(item.realPath)
    seenLogicalRoots.add(item.source.logicalRoot)
    sources.push(item.source)
  }
  return { sources, skipped, warnings }
}
