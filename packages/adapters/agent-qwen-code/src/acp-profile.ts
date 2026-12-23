/** Qwen Code 0.x official ACP harness profile (differences only). */

import {
  buildGenericAcpPermissionEvent,
  objectValue,
  stringValue,
  type AcpHarnessProfile,
  type AcpPermissionEventInput,
} from '@she/agent-runtime'
import type { AgentEvent } from '@she/protocol'
import {
  inferQwenPermissionAction,
  normalizeQwenPermissionOptions,
  type QwenRawToolCall,
} from '@she/approval/qwen'

function buildQwenPermissionEvent(input: AcpPermissionEventInput): AgentEvent {
  if (input.options.length === 0) {
    return buildGenericAcpPermissionEvent(input, 'Qwen')
  }
  const toolMeta = objectValue(input.toolCall?._meta)
  const requestMeta = objectValue(input.params._meta)
  const meta = toolMeta === undefined && requestMeta === undefined
    ? undefined
    : { ...(toolMeta ?? {}), ...(requestMeta ?? {}) }
  const rawToolCall: QwenRawToolCall = {
    ...(stringValue(input.toolCall?.title) === undefined ? {} : { title: stringValue(input.toolCall?.title)! }),
    ...(stringValue(input.toolCall?.kind) === undefined ? {} : { kind: stringValue(input.toolCall?.kind)! }),
    ...(stringValue(input.toolCall?.name) === undefined ? {} : { name: stringValue(input.toolCall?.name)! }),
    ...(meta === undefined ? {} : { _meta: meta }),
    ...(input.toolCall?.rawInput === undefined ? {} : { rawInput: input.toolCall.rawInput }),
    ...(input.toolCall?.input === undefined ? {} : { input: input.toolCall.input }),
    ...(input.toolCall?.content === undefined ? {} : { content: input.toolCall.content }),
  }
  const action = inferQwenPermissionAction(rawToolCall)
  return {
    kind: 'permission-request',
    requestId: input.interactionId,
    toolName: action.toolName,
    ...(rawToolCall.kind === undefined ? {} : { toolKind: rawToolCall.kind }),
    runtimeId: 'qwen-code-0',
    action,
    options: normalizeQwenPermissionOptions(input.options),
  }
}

export const QWEN_CODE0_ACP_PROFILE: AcpHarnessProfile = {
  adapterId: 'qwen-code-0',
  displayName: 'Qwen Code 0 (ACP)',
  defaultBinary: 'qwen',
  defaultArgs: ['--acp'],
  stopReasonLabel: 'Qwen',
  defaults: {
    controlTimeoutMs: 60_000,
    promptTimeoutMs: 30 * 60_000,
    closeTimeoutMs: 5_000,
    maxConcurrentPrompts: 2,
  },
  session: {
    workspaceAdditionalDirectories: true,
    resumeMethod: 'session/load',
    // A real `qwen --acp` 0.29.5 stdio ACP probe returns -32601 for
    // session/close (the qwen serve HTTP dispatcher has a different method
    // surface). Keep close disabled until upstream stdio ACP implements it.
    closeOnDispose: false,
    closeCatalogSession: false,
  },
  permission: {
    buildEvent: buildQwenPermissionEvent,
  },
}
