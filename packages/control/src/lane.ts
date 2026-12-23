/** Lane identity helpers for legacy queue and audit metadata. */

import type { Task, Topic } from '@she/core'

export interface LaneTaskRef {
  readonly taskId: string
  readonly agentId?: string
  readonly agentSessionId?: string | null
}

/**
 * Resolve the audit lane key for a task.
 *
 * Topic no longer carries a concurrency policy. The scope-based TaskQueue v2
 * serializes by AgentSession, Workspace write lock and per-Agent concurrency;
 * `laneKey` remains audit metadata only. The legacy TopicQueue fallback still
 * treats each Topic as one serial lane until it is removed in TP4.1 Stage 4.
 */
export function resolveTaskLane(topic: Topic | undefined, task: LaneTaskRef): string {
  if (topic !== undefined) return `topic:${topic.id}`
  return task.agentSessionId === undefined || task.agentSessionId === null || task.agentSessionId === ''
    ? `agent:${task.agentId?.trim() || 'unassigned'}`
    : `session:${task.agentSessionId}`
}

export function taskLane(topic: Topic | undefined, task: Task): string {
  return task.laneKey?.trim() || resolveTaskLane(topic, {
    taskId: task.id,
    ...(task.agentId === undefined ? {} : { agentId: task.agentId }),
    agentSessionId: task.agentSessionId,
  })
}
