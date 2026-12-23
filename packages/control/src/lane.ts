/** Lane identity and concurrency policy helpers. */

import type { Task, Topic } from '@she/core'

export interface LaneTaskRef {
  readonly taskId: string
  readonly agentId?: string
  readonly agentSessionId?: string | null
}

/**
 * Resolve the scheduling lane for a task.
 *
 * Every policy also applies a hard session barrier in TopicQueue: the same
 * AgentSession is never allowed to run two prompts concurrently, even under
 * `parallel`.
 */
export function resolveTaskLane(topic: Topic | undefined, task: LaneTaskRef): string {
  if (topic === undefined) {
    // Topic-free tasks no longer share a Topic lane. The hard serialization
    // boundary is the AgentSession; laneKey remains audit metadata.
    return task.agentSessionId === undefined || task.agentSessionId === null || task.agentSessionId === ''
      ? `agent:${task.agentId?.trim() || 'unassigned'}`
      : `session:${task.agentSessionId}`
  }
  const policy = topic.concurrencyPolicy ?? 'serial'
  switch (policy) {
    case 'per-agent':
      return `topic:${topic.id}:agent:${task.agentId?.trim() || 'unassigned'}`
    case 'per-session':
      return task.agentSessionId === undefined || task.agentSessionId === null || task.agentSessionId === ''
        ? `topic:${topic.id}:unassigned`
        : `session:${task.agentSessionId}`
    case 'parallel':
      return `task:${task.taskId}`
    case 'serial':
    default:
      return `topic:${topic.id}`
  }
}

export function taskLane(topic: Topic | undefined, task: Task): string {
  return task.laneKey?.trim() || resolveTaskLane(topic, {
    taskId: task.id,
    ...(task.agentId === undefined ? {} : { agentId: task.agentId }),
    agentSessionId: task.agentSessionId,
  })
}
