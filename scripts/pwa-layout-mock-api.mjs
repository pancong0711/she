#!/usr/bin/env node
/** Deterministic mock API data for the PWA browser layout smoke test. */

const NOW = Date.parse('2026-12-11T12:00:00.000Z')
const LONG = '布局压力测试'.repeat(20) + 'A'.repeat(180)
const LONG_ID = `resource-${'0123456789abcdef'.repeat(4)}`

const topicId = `topic-${LONG_ID}`
const taskId = `task-${LONG_ID}`
const agentId = `agent-${LONG_ID}`
const sessionId = `session-${LONG_ID}`
const sandboxName = `sandbox-${LONG_ID}`

const task = {
  taskId,
  topicId,
  seq: 42,
  status: 'running',
  priority: 'normal',
  risk: 'low',
  excerpt: `${LONG} /${taskId}`,
  agentSessionId: sessionId,
  agentId,
  sandboxName,
  laneKey: `lane-${LONG}`,
  sessionMode: 'reuse',
  createdAt: NOW - 60_000,
  updatedAt: NOW,
  startedAt: NOW - 30_000,
}

const topic = {
  id: topicId,
  title: `Topic ${LONG}`,
  description: LONG,
  status: 'active',
  workspaceKey: `workspace-${LONG}`,
  defaultAgentId: agentId,
  concurrencyPolicy: 'per-session',
  tags: [`tag-${LONG}`, 'stress'],
  counts: { agents: 3, sessions: 4, tasks: 7, runningTasks: 2 },
  createdAt: NOW - 86_400_000,
  updatedAt: NOW,
  lastActiveAt: NOW,
}

const agent = {
  id: agentId,
  displayName: `Agent ${LONG}`,
  kind: 'sandbox',
  adapterId: 'qwen-code-0',
  runtime: 'sandbox',
  endpoint: `http://127.0.0.1:4102/${LONG_ID}`,
  sandboxName,
  workspaceKey: topic.workspaceKey,
  health: 'healthy',
  enabled: true,
  agentRole: 'worker',
  version: '0.29.5',
  detail: LONG,
  capabilities: ['prompt.stream', 'session.resume', `tool.${LONG}`],
  lastCheckedAt: NOW,
  concurrencyLimit: 2,
}

const sandbox = {
  name: sandboxName,
  role: 'worker',
  agentRole: 'worker',
  agentId,
  status: 'running',
  networkMode: 'model-proxy',
  image: `registry.example.test/${'very-long-image-name-'.repeat(16)}:0.29.5`,
  imageDigest: `sha256:${'f'.repeat(64)}`,
  createdAt: NOW - 3_600_000,
  startedAt: NOW - 3_500_000,
  health: 'ok',
  lastError: `容器诊断错误 ${LONG}`,
  labels: { 'she.agent.id': 'qwen-code-0', [`label-${LONG}`]: LONG },
  agentRuntime: { kind: 'qwen-code-0', state: 'ready', promptConcurrency: 2 },
  workspaceMount: { source: `/home/user/${LONG}`, readOnly: false, label: LONG },
  modelProxy: {
    endpoint: `http://127.0.0.1:9999/${LONG_ID}`,
    sidecarName: `she-model-proxy-${LONG_ID}`,
    state: 'running',
    capabilityId: LONG_ID,
    expiresAt: NOW + 3_600_000,
    provider: 'openai-compatible',
    credentialId: LONG_ID,
    detached: false,
    routes: [{
      id: LONG_ID,
      provider: 'openai-compatible',
      credentialId: LONG_ID,
      endpoint: `http://127.0.0.1:9999/${LONG_ID}`,
      expiresAt: NOW + 3_600_000,
      allowedModels: [LONG],
    }],
  },
}

const sharedWorkspace = {
  id: 'team-shared',
  name: `Shared ${LONG}`,
  ownerAgentId: agentId,
  mountPath: '/shared/team-shared',
  createdAt: NOW - 20_000,
  updatedAt: NOW,
  bindings: [
    { agentId, sandboxName, mode: 'rw', sandboxStatus: 'running' },
    { agentId: 'worker-reader', sandboxName: 'sbx-reader', mode: 'ro', sandboxStatus: 'stopped' },
  ],
}

const messages = [{
  id: `message-${LONG_ID}`,
  kind: 'coordination.request',
  deliveryClass: 'interactive',
  state: 'delivered',
  priority: 'high',
  createdAt: NOW,
  taskId,
  topicId,
  senderAgentId: agentId,
  recipientAgentId: agentId,
  threadId: `thread-${LONG_ID}`,
  summary: LONG,
  attempt: 2,
  lastError: LONG,
}, {
  id: `message-failed-${LONG_ID}`,
  kind: 'coordination.response',
  deliveryClass: 'background',
  state: 'dead-letter',
  priority: 'normal',
  createdAt: NOW - 10_000,
  taskId,
  topicId,
  senderAgentId: agentId,
  recipientAgentId: agentId,
  threadId: `thread-${LONG_ID}`,
  summary: LONG,
  attempt: 9,
  lastError: LONG,
}]

const health = {
  status: 'ok',
  service: 'she-control-plane',
  version: '0.4.15-dev.4',
  protocolVersion: 'gateway.v1',
  capabilities: { values: ['task.submit', 'events.stream', 'team.tools'] },
  checkedAt: NOW,
  worker: { enabled: true, state: 'idle', updatedAt: NOW },
  scheduler: { enabled: true, leader: true, updatedAt: NOW },
}

const brokerHealth = {
  status: 'ok',
  provider: 'she-broker',
  version: '0.2.2',
  protocolVersion: 'sandbox.v1',
  capabilities: { values: ['sandbox.create', 'sandbox.exec'] },
  checkedAt: NOW,
}

const companionHealth = {
  status: 'ok',
  pid: 12345,
  repoRoot: `/home/user/${LONG}`,
  distDir: '/tmp/she/pwa/dist',
  controlSocketPath: `/tmp/she/${LONG_ID}.sock`,
  brokerSocketPath: `/tmp/she/${LONG_ID}-broker.sock`,
  activeJobId: null,
  version: '0.8.18-dev.4',
  supervised: true,
  sourceCheckout: false,
  installRoot: '/tmp/she',
  launcherVersion: '0.8.18-dev.4',
  launcherInstalled: true,
}

const coreStatus = {
  companion: '0.8.18-dev.4',
  supervisor: { state: 'running', external: false, pid: 12345, startedAt: NOW - 10_000, lastError: null, logs: [] },
  installed: {
    root: '/tmp/she', current: '0.4.15-dev.4', currentTarget: '/tmp/she/current',
    previous: '0.4.15-dev.3', previousTarget: '/tmp/she/previous',
  },
  controlPlane: { reachable: true, httpStatus: 200, response: health },
  broker: { reachable: true, httpStatus: 200, response: brokerHealth },
  lastUpdate: { at: NOW, manifestUrl: `https://example.test/${LONG_ID}`, from: '0.4.15-dev.3', to: '0.4.15-dev.4', status: 'succeeded' },
}

const operationalHealth = {
  schema: 1,
  generatedAt: NOW,
  status: 'warn',
  ok: 5,
  warn: 1,
  fail: 0,
  checks: [{ id: 'long-check', label: '长文本检查', status: 'warn', detail: LONG, remediation: LONG, target: 'model-access' }],
  components: {
    companion: { version: '0.8.18-dev.4', supervised: true },
    control: { reachable: true, worker: 'idle', schedulerLeader: true },
    broker: { reachable: true },
    modelProxy: { state: 'running', activeCapabilities: 2 },
    credentials: { count: 3 },
    capabilities: { count: 4 },
    sandboxes: { total: 1, running: 1, failed: 0, proxyDegraded: 0 },
    agents: { enabled: 1, unhealthy: 0 },
    tasks: { total: 1, running: 1, attention: 0 },
  },
  errors: [LONG],
}

const sandboxPreferences = {
  path: `/tmp/she/${LONG_ID}.json`,
  config: {
    schema: 1,
    defaultImage: sandbox.image,
    imageSource: 'docker-hub',
    networkMode: 'model-proxy',
    resources: { cpus: 2, memoryMb: 4096, pids: 1024 },
  },
  catalog: [{ id: 'qwen-code-0', label: `Qwen ${LONG}`, image: sandbox.image, description: LONG }],
  imageSources: [{ id: 'docker-hub', label: 'Docker Hub', registryPrefix: null, description: LONG }],
  localImages: [sandbox.image],
}

const agentGroups = [{
  id: `team-${LONG_ID}`,
  schema: 1,
  name: `TeamGroup ${LONG}`,
  description: LONG,
  kind: 'team',
  scope: { kind: 'owner' },
  visibility: 'private',
  capabilities: ['team.message', LONG],
  enabled: true,
  topicId,
  createdBy: 'user:pwa',
  createdAt: NOW - 86_400_000,
  updatedAt: NOW,
}]

const groupMembers = [{
  groupId: agentGroups[0].id,
  agentId,
  enabled: true,
  weight: 1,
  addedBy: 'user:pwa',
  addedAt: NOW,
}]

const agentWork = {
  agentId,
  configuredConcurrency: 2,
  effectiveConcurrency: 2,
  running: [],
  queued: [],
  recent: [],
  updatedAt: NOW,
}

const diagnostics = {
  agent,
  credentialAvailable: true,
  info: { [LONG]: LONG },
  models: [{ providerId: 'openai', modelId: `model-${LONG}`, name: LONG, variants: [] }],
  checks: [{ id: 'health', status: 'ok', label: LONG, detail: LONG }],
  checkedAt: NOW,
}

const modelCatalog = {
  agentId,
  current: { providerId: 'openai', modelId: 'qwen3-coder' },
  models: [{ providerId: 'openai', modelId: 'qwen3-coder', name: LONG, variants: [] }],
  supportsLiveSwitch: true,
  checkedAt: NOW,
}

const taskDetail = {
  task,
  topic: { id: topicId, title: topic.title, status: 'active', workspaceKey: topic.workspaceKey, concurrencyPolicy: 'per-session' },
  session: null,
  lease: null,
  artifacts: [],
  events: [{ eventId: `event-${LONG_ID}`, sequence: 1, cursor: `evt:${LONG_ID}`, type: 'task.updated', occurredAt: NOW, payload: { long: LONG } }],
}

const eventPage = {
  events: [{ eventId: `event-${LONG_ID}`, cursor: `evt:${LONG_ID}`, sequence: 1, aggregateType: 'task', aggregateId: taskId, type: 'task.updated', occurredAt: NOW, payload: { long: LONG } }],
  nextCursor: `evt:${LONG_ID}`,
  hasMore: false,
}

function wrapped(value) {
  return { ok: true, value }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/** Return deterministic JSON for a PWA API request, or undefined for non-API paths. */
export function mockPwaApiResponse(pathname) {
  if (!pathname.startsWith('/v1/') && !pathname.startsWith('/api/') && !pathname.startsWith('/broker/')) return undefined
  let body
  if (pathname === '/v1/health') body = health
  else if (pathname === '/broker/v1/health') body = brokerHealth
  else if (pathname === '/v1/snapshot') body = wrapped({ protocolVersion: 'gateway.v1', generatedAt: NOW, cursor: `cursor-${LONG_ID}`, tasks: [task] })
  else if (pathname === '/v1/topics') body = wrapped([topic])
  else if (pathname.startsWith('/v1/topics/')) body = wrapped({ ...topic, bindings: [], sessions: [], tasks: [task], preferredSessions: [] })
  else if (pathname === '/v1/tasks') body = wrapped([task])
  else if (pathname.startsWith('/v1/tasks/')) body = wrapped(taskDetail)
  else if (pathname === '/v1/communications') body = wrapped(messages)
  else if (pathname === '/v1/communications/page') body = wrapped({ messages, hasMore: false, nextOffset: null })
  else if (pathname === '/v1/communications/deferred/status') body = wrapped({ state: 'running', activatedTotal: 1, expiredTotal: 0, waitingCount: 2, lastError: LONG })
  else if (pathname.startsWith('/v1/communications/')) body = wrapped({
    ...messages[0], schema: 1, idempotencyKey: LONG_ID, senderRole: 'worker', recipientRole: 'worker',
    claimedAt: NOW, correlation: { threadId: messages[0].threadId, taskId, topicId },
    payload: { type: 'text', text: LONG },
  })
  else if (pathname === '/v1/agent-registry') body = wrapped([agent])
  else if (pathname === '/v1/shared-workspaces') body = wrapped([sharedWorkspace])
  else if (pathname === '/v1/agents') body = wrapped({
    configured: true, adapterId: 'qwen-code-0', displayName: agent.displayName, url: agent.endpoint,
    username: 'agent', credentialFile: `/tmp/${LONG_ID}`, health: { ok: true, adapterId: 'qwen-code-0', protocolVersion: 'agent.v1', checkedAt: NOW },
    workspace: { key: topic.workspaceKey, path: `/workspace/${LONG_ID}`, readOnly: false },
  })
  else if (/^\/v1\/agents\/[^/]+\/diagnostics$/.test(pathname)) body = wrapped(diagnostics)
  else if (/^\/v1\/agents\/[^/]+\/models$/.test(pathname)) body = wrapped(modelCatalog)
  else if (/^\/v1\/agents\/[^/]+\/work$/.test(pathname)) body = wrapped(agentWork)
  else if (/^\/v1\/agents\/[^/]+\/tasks$/.test(pathname)) body = wrapped([task])
  else if (pathname === '/v1/agent-groups') body = wrapped(agentGroups)
  else if (pathname === '/v1/agent-groups/memberships') body = wrapped(agentGroups.map(group => ({ group, members: groupMembers.filter(member => member.groupId === group.id) })))
  else if (/^\/v1\/agent-groups\/[^/]+\/members$/.test(pathname)) body = wrapped(groupMembers)
  else if (/^\/v1\/agent-groups\/[^/]+\/audit\/page$/.test(pathname)) body = wrapped({
    events: [{
      eventId: `audit-${LONG_ID}`, type: 'team_tool.invoked', occurredAt: NOW, actorId: agentId,
      toolName: LONG, ok: true, messageIds: [messages[0].id], taskIds: [taskId], error: LONG,
    }],
    nextCursor: null,
    hasMore: false,
  })
  else if (/^\/v1\/agent-groups\/[^/]+\/audit$/.test(pathname)) body = wrapped([{
    eventId: `audit-${LONG_ID}`, type: 'team_tool.invoked', occurredAt: NOW, actorId: agentId,
    toolName: LONG, ok: true, messageIds: [messages[0].id], taskIds: [taskId], error: LONG,
  }])
  else if (/^\/v1\/agent-groups\/[^/]+\/agents\/models$/.test(pathname)) body = wrapped([modelCatalog])
  else if (/^\/v1\/agent-groups\/[^/]+\/backup\/connection$/.test(pathname)) body = { ok: true }
  else if (/^\/v1\/agent-groups\/[^/]+\/backups$/.test(pathname)) body = wrapped([])
  else if (/^\/v1\/agent-groups\/[^/]+\/restores$/.test(pathname)) body = wrapped([])
  else if (pathname === '/v1/schedules') body = wrapped([])
  else if (pathname === '/v1/sessions') body = wrapped([])
  else if (pathname === '/v1/approvals') body = wrapped([])
  else if (pathname === '/v1/approval-grants') body = wrapped([])
  else if (pathname === '/v1/task-execution-grants') body = wrapped([])
  else if (pathname === '/v1/work-tasks') body = wrapped([])
  else if (pathname === '/v1/team-federation-links') body = wrapped([])
  else if (pathname === '/v1/team-lead-grants') body = wrapped([])
  else if (pathname === '/v1/admin/events') body = wrapped(eventPage)
  else if (pathname === '/v1/connectors') body = wrapped({ schema: 1, connectors: [] })
  else if (pathname === '/api/health') body = wrapped(companionHealth)
  else if (pathname === '/api/core/status') body = wrapped(coreStatus)
  else if (pathname === '/api/operational-health') body = wrapped(operationalHealth)
  else if (pathname === '/api/admin/model-proxy/status') body = wrapped({ enabled: true, state: 'running', endpoint: `/tmp/${LONG_ID}.sock`, activeCapabilities: 2, updatedAt: NOW, lastError: LONG })
  else if (pathname === '/api/admin/model-proxy/capabilities') body = wrapped([])
  else if (pathname === '/api/credentials') body = wrapped({ path: `/tmp/${LONG_ID}.json`, credentials: [] })
  else if (pathname === '/api/sandbox/preferences') body = wrapped(sandboxPreferences)
  else if (pathname === '/api/sandbox/agent-recipes') body = wrapped([])
  else if (pathname === '/api/workspaces') body = wrapped({
    path: `/tmp/${LONG_ID}.json`,
    workspaces: [{ id: LONG_ID, label: LONG, path: `/home/user/${LONG}`, realPath: `/home/user/${LONG}`, mode: 'read-write', authorizedAt: NOW, exists: true, isDirectory: true, readable: true, writable: true, leafAuthorized: true, warnings: [LONG] }],
  })
  else if (pathname === '/api/packages') body = wrapped([])
  else if (pathname === '/api/platform') body = wrapped({
    schema: 1, checkedAt: NOW,
    runtime: { platform: 'linux', arch: 'x64', release: LONG, node: 'v24.0.0', uid: 1000, home: `/home/${LONG}`, shell: '/bin/sh', wsl: false, pathSeparator: ':' },
    docker: { available: true, mode: 'rootless', version: '27.0.0' },
    capabilities: { docker: true }, supportMatrix: [], notes: [LONG],
  })
  else if (pathname === '/api/preflight') body = wrapped({ at: NOW, ok: true, checks: [{ type: 'check', status: 'warn', label: LONG, detail: LONG, requirement: 'recommended', remediation: LONG }], warnings: [], summary: { requiredReady: true, sandboxReady: true, warnings: 1, failures: 0 } })
  else if (pathname === '/api/autostart') body = wrapped({ enabled: false, mode: 'disabled', path: null, note: LONG })
  else if (pathname === '/api/feishu4dsh/connector') body = wrapped({
    schema: 1, installed: true, binary: 'feishu4dsh-gateway', version: '0.31.1', targetVersion: '0.31.1',
    sheClientVersion: '0.1.6', sheClientTargetVersion: '0.1.6',
    sheProtocolVersion: '0.1.4', sheProtocolTargetVersion: '0.1.4',
    installRoot: `/tmp/${LONG_ID}`, packageName: 'feishu4dsh', detail: LONG,
  })
  else if (pathname === '/api/feishu4dsh/connector/latest') body = wrapped({ status: 'current', upstreamVersion: '0.31.1', verifiedVersion: '0.31.1' })
  else if (pathname.startsWith('/api/connectors/defaults')) body = wrapped({
    channel: 'feishu', connectorId: `connector-${LONG_ID}`, label: LONG, statusEndpoint: `http://127.0.0.1/${LONG_ID}`,
    processMode: 'external', envFile: `/tmp/${LONG_ID}.env`, restartPolicy: 'never', restartDelayMs: 2000,
    capabilities: ['feishu.receive', 'feishu.send'], enabled: true, envRoot: '/tmp',
  })
  else if (/^\/api\/connectors\/[^/]+\/env$/.test(pathname)) body = wrapped({ path: `/tmp/${LONG_ID}.env`, exists: true, permissionsOk: true, channel: 'feishu', credentialsConfigured: true, appIdConfigured: true, appSecretConfigured: true, appId: LONG_ID, domain: 'feishu', progressMode: 'collapse', workerTaskDisplay: 'summary-only' })
  else if (pathname === '/api/home/status') body = wrapped({ installed: true, version: '0.8.18-dev.4' })
  else if (pathname === '/api/updates/status') body = wrapped({ channel: 'dev', current: '0.8.18-dev.4', available: null, needsUpdate: false })
  else if (pathname === '/broker/v1/sandboxes') body = wrapped([sandbox])
  else if (/^\/broker\/v1\/sandboxes\/[^/]+\/stats$/.test(pathname)) body = { ok: true, value: null }
  else if (/^\/broker\/v1\/sandboxes\/[^/]+\/diagnostics$/.test(pathname)) body = wrapped({ name: sandboxName, container: { state: 'running', image: sandbox.image }, checks: [{ id: 'long', status: 'warn', label: LONG, detail: LONG }], checkedAt: NOW })
  else if (/^\/broker\/v1\/sandboxes\/[^/]+\/logs$/.test(pathname)) body = wrapped({ name: sandboxName, lines: [`${LONG}\n${LONG}`], truncated: false })
  else if (/^\/broker\/v1\/sandboxes\/[^/]+\/model-proxy\/audit$/.test(pathname)) body = wrapped([])
  else if (/^\/broker\/v1\/sandboxes\/[^/]+\/model-proxy\/health$/.test(pathname)) body = wrapped({ ok: true, sidecarName: `proxy-${LONG_ID}`, checkedAt: NOW, detail: LONG })
  else if (pathname.startsWith('/v1/')) body = wrapped([])
  else if (pathname.startsWith('/api/')) body = wrapped({})
  else body = wrapped([])
  return { status: 200, body: clone(body) }
}
