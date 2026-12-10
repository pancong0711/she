/** Canonical agent permission event fixtures. */

import type { AgentPermissionRequestEvent } from './agent.js'

export const AGENT_PERMISSION_REQUEST_FIXTURE: AgentPermissionRequestEvent = {
  kind: 'permission-request',
  requestId: 'permission-fixture-1',
  toolName: 'Fetch',
  toolKind: 'network',
  runtimeId: 'qwen-code-0',
  action: {
    kind: 'network',
    toolName: 'Fetch',
    hosts: ['example.com'],
  },
  options: [
    { optionId: 'allow', effect: 'approve', scope: 'once', label: '允许本次' },
    { optionId: 'deny', effect: 'reject', scope: 'once', label: '拒绝' },
  ],
  rawInputDigest: 'sha256:3333333333333333333333333333333333333333333333333333333333333333',
}
