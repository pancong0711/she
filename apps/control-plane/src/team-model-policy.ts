/** Resolve a team member's model allow-list, default model and token-credit budget. */

import type { TeamMemberModelPolicy } from '@she/core'
import type { AgentModelRef } from '@she/protocol'

export interface TeamModelPolicyResolution {
  readonly model?: AgentModelRef
  readonly maxCreditsPerTask?: number
}

function sameModel(left: AgentModelRef, right: AgentModelRef): boolean {
  return left.providerId === right.providerId
    && left.modelId === right.modelId
    && (left.variant ?? '') === (right.variant ?? '')
    && (left.effort ?? '') === (right.effort ?? '')
}

/** Apply a Flat Team member policy to one task's resolved agent model. */
export function resolveTeamModelPolicy(input: {
  readonly agentId: string
  readonly resolvedModel?: AgentModelRef
  readonly policy?: TeamMemberModelPolicy
}): TeamModelPolicyResolution {
  const policy = input.policy
  if (policy === undefined) return input.resolvedModel === undefined ? {} : { model: input.resolvedModel }
  const selected = policy.defaultModel ?? input.resolvedModel ?? policy.allowedModels?.[0]
  if (policy.allowedModels !== undefined && selected !== undefined && !policy.allowedModels.some(model => sameModel(model, selected))) {
    throw new Error(`team model policy does not allow ${selected.providerId}/${selected.modelId} for agent ${input.agentId}`)
  }
  return {
    ...(selected === undefined ? {} : { model: selected }),
    ...(policy.maxCreditsPerTask === undefined ? {} : { maxCreditsPerTask: policy.maxCreditsPerTask }),
  }
}
