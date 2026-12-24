/**
 * Compatibility facade for the PWA API surface.
 *
 * New code should import from the domain module directly (`./api/core.js`,
 * `./api/broker.js`, `./api/companion.js`, ...). The facade remains so older
 * pages and external snippets keep working without a breaking import churn.
 */

export {
  DEFAULT_COMPANION_URL,
  apiBase,
  brokerBase,
  getCompanionUrl,
  getPairingToken,
  invalidateQueries,
  isLocalOrigin,
  setCompanionUrl,
  setPairingToken,
} from './api/http.js'
export * from './api/constants.js'
export * from './api/companion.js'
export * from './api/packages.js'
export * from './api/core.js'
export * from './api/broker.js'
export * from './api/jobs.js'
export * from './api/updates.js'
export * from './api/events.js'
export * from './api/admin.js'
export * from './api/gateway.js'
export * from './api/runtime.js'
export * from './api/approvals.js'
export * from './api/approval-grants.js'
export * from './api/task-execution-grants.js'
export * from './api/worker-grants.js'
export * from './api/conversation-routes.js'
export * from './api/user-agent-grants.js'
export * from './api/team-authorizations.js'
export * from './api/proposals.js'
export * from './api/shared-workspaces.js'

export type {
  AgentDiagnosticsView,
  AgentGroupView,
  AnyApprovalView,
  ApprovalGrantListQuery,
  ApprovalGrantView,
  AgentInstanceView,
  AgentModelCatalogView,
  AgentWorkView,
  AgentInteractionField,
  AgentRuntimeStatus,
  ApprovalListQuery,
  CancelApprovalApiRequest,
  CreateApprovalGrantRequest,
  CreateTaskExecutionGrantRequest,
  ResolveApprovalApiRequest,
  RevokeApprovalGrantRequest,
  RevokeTaskExecutionGrantRequest,
  AgentSessionView,
  ArtifactListItem,
  ConversationBindingView,
  CreateAgentSessionRequest,
  CreateConversationBindingRequest,
  CreateTopicRequest,
  CreateWorkspaceRequest,
  GatewayApprovalEvent,
  GatewayHealth,
  GatewayServerEvent,
  GatewaySnapshot,
  GatewayTaskSnapshot,
  SandboxBrokerHealth,
  SandboxStats,
  SandboxView,
  CancelTaskRequest,
  ClearTopicHistoryResultView,
  CreateScheduleRequest,
  RetryTaskRequest,
  RuntimeActivityView,
  ScheduleDetailView,
  ScheduleRunView,
  ScheduleTriggerView,
  ScheduleView,
  ReplySessionInteractionRequest,
  SessionInteractionView,
  SessionMessageView,
  SessionTranscriptView,
  SubmitTaskRequest,
  SubmitTaskResponse,
  TaskDetailView,
  TeamLeadGrantView,
  TaskExecutionGrantListQuery,
  TaskExecutionGrantView,
  WorkerGrantView,
  ConversationEntryRouteView,
  UserAgentGrantView,
  CreateUserAgentGrantRequest,
  UpdateUserAgentGrantRequest,
  RevokeUserAgentGrantRequest,
  UserAgentAccessModeView,
  TeamAuthorizationSummaryView,
  CreateConversationEntryRouteRequest,
  UpdateConversationEntryRouteRequest,
  CreateWorkerGrantRequest,
  UpdateWorkerGrantRequest,
  TaskProposalView,
  ProposalListItemView,
  ProposalLifecycleStatusView,
  ProposalWorkTaskMaterializationView,
  ExecuteWorkTaskRequest,
  ExecuteWorkTaskResponse,
  WorkTaskResultItemView,
  WorkTaskStatusView,
  TopicDetailView,
  UpdateAgentRegistrationRequest,
  TopicSummaryView,
  UpdateScheduleRequest,
  UpdateTopicRequest,
  WorkspaceView,
} from '@she/protocol'
