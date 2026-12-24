/** Bounded host-only collaboration signals for the shared-folder topology graph. */

import type { ArtifactTaskSummary, Task } from '@she/core'
import type { SharedTopologyCollaborationView } from '@she/protocol'

const DEFAULT_MAX_PAIRS = 200

export interface SharedTopologyCollaborationDeps {
  readonly listTasks: () => Promise<readonly Task[]>
  readonly summarizeArtifactsByTask?: () => Promise<readonly ArtifactTaskSummary[]>
  readonly maxPairs?: number
}

interface PairAccumulator {
  readonly sourceAgentId: string
  readonly targetAgentId: string
  taskInteractions: number
  outputFiles: number
  outputBytes: number
  outputByteSquareSum: number
}

function text(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

function canonicalPair(left: string, right: string): readonly [string, string] {
  return left < right ? [left, right] : [right, left]
}

function pairKey(left: string, right: string): string {
  const [source, target] = canonicalPair(left, right)
  return `${source}|${target}`
}

/**
 * Derive pairwise collaboration evidence from task-tree edges and output
 * artifacts. This is intentionally aggregate-only: no prompts, file names,
 * contents, tool args or secrets leave the control plane.
 *
 * A delegated task contributes one "task interaction" between the executing
 * Agent and its parent/Coordinator Agent; artifacts produced by that task are
 * attributed to the same pair. A task without an Agent-to-Agent relationship
 * does not affect layout.
 */
export async function loadSharedTopologyCollaboration(
  deps: SharedTopologyCollaborationDeps,
): Promise<readonly SharedTopologyCollaborationView[]> {
  const [tasks, artifactSummaries] = await Promise.all([
    deps.listTasks(),
    deps.summarizeArtifactsByTask === undefined
      ? Promise.resolve<readonly ArtifactTaskSummary[]>([])
      : deps.summarizeArtifactsByTask(),
  ])
  const tasksById = new Map(tasks.map(task => [task.id, task]))
  const artifactsByTask = new Map(artifactSummaries.map(summary => [summary.taskId, summary]))
  const pairs = new Map<string, PairAccumulator>()

  for (const task of tasks) {
    const executor = text(task.agentId) ?? text(task.createdByAgentId)
    if (executor === undefined) continue
    const parent = task.parentTaskId === undefined ? undefined : tasksById.get(task.parentTaskId)
    const counterpart = text(parent?.agentId)
      ?? text(task.coordinatorAgentId)
      ?? text(parent?.createdByAgentId)
    if (counterpart === undefined || counterpart === executor) continue

    const key = pairKey(executor, counterpart)
    const [sourceAgentId, targetAgentId] = canonicalPair(executor, counterpart)
    const current = pairs.get(key) ?? {
      sourceAgentId,
      targetAgentId,
      taskInteractions: 0,
      outputFiles: 0,
      outputBytes: 0,
      outputByteSquareSum: 0,
    }
    current.taskInteractions += 1
    const artifact = artifactsByTask.get(task.id)
    if (artifact !== undefined) {
      current.outputFiles += Math.max(0, artifact.count)
      current.outputBytes += Math.max(0, artifact.totalBytes)
      current.outputByteSquareSum += Math.max(0, artifact.byteSquareSum)
    }
    pairs.set(key, current)
  }

  const maxPairs = Math.max(1, Math.trunc(deps.maxPairs ?? DEFAULT_MAX_PAIRS))
  return [...pairs.values()]
    .sort((left, right) => {
      const leftScore = left.taskInteractions * 10 + left.outputFiles * 2 + Math.log1p(left.outputBytes)
      const rightScore = right.taskInteractions * 10 + right.outputFiles * 2 + Math.log1p(right.outputBytes)
      return rightScore - leftScore
        || left.sourceAgentId.localeCompare(right.sourceAgentId)
        || left.targetAgentId.localeCompare(right.targetAgentId)
    })
    .slice(0, maxPairs)
}
