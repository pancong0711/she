import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(import.meta.dirname, '..', 'src')

function vueFiles(path = SRC): string[] {
  const result: string[] = []
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const target = join(path, entry.name)
    if (entry.isDirectory()) result.push(...vueFiles(target))
    else if (entry.isFile() && entry.name.endsWith('.vue')) result.push(target)
  }
  return result
}

describe('PWA layout guards', () => {
  it('wraps every data table in a horizontal-scroll container', () => {
    for (const file of vueFiles()) {
      const text = readFileSync(file, 'utf8')
      const tableCount = (text.match(/<table\b/g) ?? []).length
      if (tableCount === 0) continue
      const wrapperCount = (text.match(/class="[^"]*support-table-wrap/g) ?? []).length
      expect(wrapperCount, `${file}: table count ${String(tableCount)} exceeds responsive wrappers ${String(wrapperCount)}`)
        .toBeGreaterThanOrEqual(tableCount)
    }
  })

  it('renders each saved API key card on its own full-width row', () => {
    const page = readFileSync(join(SRC, 'pages/ModelAccessPage.vue'), 'utf8')
    expect(page).toMatch(/\.credential-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(page).not.toMatch(/\.credential-grid\s*\{[^}]*repeat\(auto-fit/)
    expect(page).toMatch(/\.credential-card\s*\{[^}]*min-width:\s*0/)
  })

  it('defines every shared CSS custom property used by pages and components', () => {
    const css = [readFileSync(join(SRC, 'style.css'), 'utf8'), ...vueFiles().map(file => readFileSync(file, 'utf8'))].join('\n')
    const defined = new Set([...css.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map(match => match[1]!))
    const used = new Set([...css.matchAll(/var\((--[a-zA-Z0-9_-]+)/g)].map(match => match[1]!))
    const missing = [...used].filter(name => !defined.has(name) && name !== '--session-hue')
    expect(missing).toEqual([])
  })


  it('loads route pages lazily instead of bundling every page into the shell', () => {
    const app = readFileSync(join(SRC, 'App.vue'), 'utf8')
    expect(app).not.toMatch(/^import\s+[A-Z][A-Za-z]+\s+from\s+'\.\/pages\//m)
    const lazyPages = [...app.matchAll(/defineAsyncComponent\(\(\) => import\('\.\/pages\/[^']+'\)\)/g)]
    expect(lazyPages.length).toBeGreaterThanOrEqual(16)
  })

  it('keeps global shell/card grid children shrinkable and prevents page-level horizontal overflow', () => {
    const css = readFileSync(join(SRC, 'style.css'), 'utf8')
    expect(css).toMatch(/\.pill\s*\{[^}]*max-width:\s*100%/)
    expect(css).toMatch(/\.pill\s*\{[^}]*overflow-wrap:\s*anywhere/)
    expect(css).toMatch(/\.small-note\s*\{[^}]*overflow-wrap:\s*anywhere/)
    expect(css).toMatch(/html,\s*body,\s*#app\s*\{[^}]*max-width:\s*100%/)
    expect(css).toMatch(/body\s*\{[^}]*overflow-x:\s*hidden/)
    expect(css).toMatch(/\.shell\s*\{[^}]*grid-template-columns:\s*240px\s+minmax\(0,\s*1fr\)/)
    expect(css).toMatch(/main\s*\{[^}]*min-width:\s*0/)
    expect(css).toMatch(/\.card\s*\{[^}]*min-width:\s*0/)
  })

  it('keeps every SFC <style> block outside the template', () => {
    for (const file of vueFiles()) {
      const text = readFileSync(file, 'utf8')
      const styleIndex = text.indexOf('<style')
      if (styleIndex < 0) continue
      const lastTemplateClose = text.lastIndexOf('</template>')
      expect(styleIndex, `${file}: <style> is nested inside <template>`).toBeGreaterThan(lastTemplateClose)
    }
  })

  it('defines shared status/readability utility classes globally', () => {
    const css = readFileSync(join(SRC, 'style.css'), 'utf8')
    for (const selector of [
      '.warn-text', '.pill.ok', '.pill.fail', '.pill-muted', '.wide-label',
      '.readiness-check', '.gateway-form', '.job-log', '.support-grid',
    ]) {
      expect(css, `style.css must define ${selector}`).toContain(selector)
    }
    expect(css).toMatch(/\.support-table\s*\{[^}]*min-width:/)
  })

  it('keeps the shell responsive by avoiding global blur and overlapping snapshot polling', () => {
    const css = readFileSync(join(SRC, 'style.css'), 'utf8')
    expect(css).not.toContain('backdrop-filter: blur(')
    const app = readFileSync(join(SRC, 'App.vue'), 'utf8')
    expect(app).not.toMatch(/setInterval\(/)
    expect(app).not.toContain('refreshLive')
    // The snapshot is gated to the dashboard poller, not the global health loop.
    expect(app).toContain('wantsSnapshot = active.value === \'dashboard\'')
    expect(app).toContain('createLivePoller')
  })

  it('bounds Chat streaming work and uses direct message references with throttled deltas', () => {
    const chat = readFileSync(join(SRC, 'pages/ChatPage.vue'), 'utf8')
    expect(chat).toContain('new Map<string, ChatMessage>()')
    expect(chat).toContain('DELTA_FLUSH_MS = 50')
    expect(chat).toContain('MAX_SEEN_EVENTS = 10_000')
    expect(chat).toContain('MAX_CHAT_MESSAGES = 1_000')
    expect(chat).not.toContain('messages.value.find(item => item.id === id)')
    expect(chat).not.toContain('messages.value.map(message =>')
  })

  it('stops automatic N+1 sandbox health fan-out and uses recursive pollers', () => {
    const sandboxes = readFileSync(join(SRC, 'pages/SandboxesPage.vue'), 'utf8')
    expect(sandboxes).not.toContain('modelProxyHealthTimer = setInterval')
    expect(sandboxes).toContain('刷新 Proxy 健康')
    const tasks = readFileSync(join(SRC, 'pages/TasksPage.vue'), 'utf8')
    expect(tasks).toContain('createLivePoller')
    expect(tasks).toContain('TASK_PAGE_SIZE = 50')
    expect(tasks).toContain('invalidateQueries()')
    expect(tasks).not.toContain('setInterval(')
    const gateway = readFileSync(join(SRC, 'components/GatewayPanel.vue'), 'utf8')
    expect(gateway).toContain('createLivePoller')
    expect(gateway).not.toContain('setInterval(')
  })

  it('polls the unified operational-health aggregate and only fans out as an explicit fallback', () => {
    const page = readFileSync(join(SRC, 'pages/DashboardPage.vue'), 'utf8')
    const unified = page.indexOf('loadOperationalHealth(signal)')
    const fallback = page.indexOf('unifiedHealth.value = null')
    const proxyStatus = page.indexOf('loadModelProxyStatus(signal)')
    expect(unified).toBeGreaterThan(-1)
    expect(fallback).toBeGreaterThan(unified)
    expect(proxyStatus).toBeGreaterThan(fallback)
    expect(page).toContain('health.components.credentials.count')
    expect(page).toContain('health.components.capabilities.count')
    expect(page).toContain('createLivePoller({ task: refreshOperationalSignals, intervalMs: 30_000 })')
  })

  it('loads Agents Team membership through one aggregate endpoint instead of group x member fan-out', () => {
    const page = readFileSync(join(SRC, 'pages/AgentsPage.vue'), 'utf8')
    expect(page).toContain('loadAgentGroupMemberships')
    expect(page).not.toContain('loadAgentGroupMembers(')
    expect(page).not.toContain('Promise.all(groups.map')
    const core = readFileSync(join(SRC, 'api/core.ts'), 'utf8')
    expect(core).toContain("'/v1/agent-groups/memberships'")
  })

  it('collapses large shared-workspace agent checkbox matrices behind an explicit picker', () => {
    const panel = readFileSync(join(SRC, 'components/SharedWorkspacePanel.vue'), 'utf8')
    expect(panel).toContain('agent-picker-shell')
    expect(panel).toContain('visibleAvailableAgents(workspace)')
    expect(panel).toContain('agentPickerOpen[workspace.id]')
    expect(panel).not.toContain('v-for="agent in availableAgents(workspace)"')
  })

  it('keeps only the curated sandbox agent images visible and puts the rest in a scrollable dropdown', () => {
    const page = readFileSync(join(SRC, 'pages/SandboxesPage.vue'), 'utf8')
    const tools = readFileSync(join(SRC, 'components/SandboxToolsPanel.vue'), 'utf8')
    const picker = readFileSync(join(SRC, 'components/AgentRecipePicker.vue'), 'utf8')
    expect(page).toContain('AgentRecipePicker')
    expect(tools).toContain('AgentRecipePicker')
    expect(page).not.toContain('v-for="recipe in sandboxAgentRecipes"')
    expect(picker).toContain('groups.primary')
    expect(picker).toContain('groups.secondary')
    expect(picker).toContain('更多 Agent 镜像')
    expect(picker).toContain('max-height: 220px')
    expect(picker).toContain('overflow-y: auto')
  })

  it('wires the sandbox apply-settings wizard through the unified transactional API', () => {
    const page = readFileSync(join(SRC, 'pages/SandboxesPage.vue'), 'utf8')
    expect(page).toContain('applySandboxSettings')
    expect(page).toContain('sandboxRecreateDraft.refreshSharedMounts')
    expect(page).toContain('sandboxRecreateDraft.teamToolsPolicy')
    expect(page).toContain('sandboxRecreateDraft.modelProxyEnabled')
    expect(page).toContain('buildSandboxRecreateModelProxySpec')
    expect(page).toContain('modelProxy: nextModelProxy')
    expect(page).toContain('同网络模式族')
    expect(page).toContain('sandboxRecreateDraft.busyPolicy')
    expect(page).toContain('sandboxRecreateDraft.networkMode')
    expect(page).toContain('migrateSandboxNetwork')
    expect(page).toContain('跨族迁移目标')
    expect(page).toContain('应用设置并重建')
    expect(page).toContain('inspectSandboxImage')
    expect(page).toContain('discoverSandboxRecreateImage(sandbox)')
    expect(page).toContain('sandboxRecreateImageDiscoverMessage')
    expect(page).toContain('sandboxRecreateAgentImagePin')
    expect(page).toContain('sandboxRecreateLocalImageOptions')
    expect(page).toContain('chooseSandboxRecreateImage')
    expect(page).toContain('buildSandboxRecreateImage')
    expect(page).toContain('sandboxRecreateImageCandidates')
    expect(page).toContain("startJob('agent-image-build'")
    expect(page).toContain('forceRecreate: true')
    expect(page).not.toContain('await recreateSandbox(')
    const brokerApi = readFileSync(join(SRC, 'api/broker.ts'), 'utf8')
    expect(brokerApi).toContain('migrateSandboxNetwork')
    expect(brokerApi).toContain('/network-migrate')
    expect(brokerApi).toContain('inspectSandboxImage')
    expect(brokerApi).toContain('/v1/images/inspect')
  })

  it('surfaces per-task active turns, durable waits and a single cancel entry', () => {
    const page = readFileSync(join(SRC, 'pages/TasksPage.vue'), 'utf8')
    expect(page).toContain('selectedTurns')
    expect(page).toContain('selectedWaits')
    expect(page).toContain('active turn')
    expect(page).toContain('/cancel {{ selected.task.taskId }}')
  })

  it('supports Ctrl+Enter and Cmd+Enter for Chat submission', () => {
    const chat = readFileSync(join(SRC, 'pages/ChatPage.vue'), 'utf8')
    expect(chat).toContain('@keydown.ctrl.enter.prevent="submit"')
    expect(chat).toContain('@keydown.meta.enter.prevent="submit"')
  })
  it('renders a draft-based shared-topology graph wired to Save & Apply', () => {
    const page = readFileSync(join(SRC, 'pages/WorkspacesPage.vue'), 'utf8')
    expect(page).toContain('SharedTopologyGraph')
    const graph = readFileSync(join(SRC, 'components/SharedTopologyGraph.vue'), 'utf8')
    expect(graph).toContain('loadSharedTopology')
    expect(graph).toContain('applySharedTopology')
    expect(graph).toContain('保存并应用')
    expect(graph).toContain('放弃更改')
    expect(graph).toContain('未保存变更')
    expect(graph).toContain('跨Team·ro')
    expect(graph).toContain('personal-folder-owner')
    expect(graph).toContain('team-star')
    expect(graph).toContain('workspace-mount')
    expect(graph).toContain('cross-team-coordinator')
    expect(graph).toContain('hexPoints')
    expect(graph).toContain('searchMatches')
    expect(graph).toContain('isAgentVisible')
    expect(graph).toContain('collaborationSignals')
    expect(graph).toContain('按宿主协作强度微调间距')
    expect(graph).not.toContain('setInterval(')
    const layout = readFileSync(join(SRC, 'shared-topology-layout.ts'), 'utf8')
    expect(layout).toContain('collaborationSignalWeight')
    expect(layout).toContain('outputByteSquareSum')
  })


  it('paginates Team messages/audit/tasks and Event Inspector instead of fixed windows', () => {
    const teams = readFileSync(join(SRC, 'pages/TeamsPage.vue'), 'utf8')
    expect(teams).toContain('loadCommunicationPage')
    expect(teams).toContain('loadAgentGroupAuditPage')
    expect(teams).toContain('loadMoreMessages')
    expect(teams).toContain('loadMoreAudit')
    expect(teams).toContain('loadMoreTeamTasks')
    expect(teams).toContain('teamGroupId: teamId')
    expect(teams).toContain('messagesHasMore')
    expect(teams).toContain('auditHasMore')
    expect(teams).toContain('teamTasksHasMore')
    expect(teams).toContain('messagesLoadMoreVersion')
    expect(teams).toContain('auditLoadMoreVersion')
    expect(teams).toContain('teamTasksLoadMoreVersion')
    expect(teams).toContain('loadedTeamId')
    expect(teams).toContain('clearSelectedTeamData')
    expect(teams).not.toContain('limit: 100,')
    expect(teams).not.toContain('limit: 200')
    const timeline = readFileSync(join(SRC, 'components/TeamMessageTimeline.vue'), 'utf8')
    expect(timeline).toContain('loadMore')
    expect(timeline).toContain('hasMore')
    const events = readFileSync(join(SRC, 'pages/EventsPage.vue'), 'utf8')
    expect(events).toContain('VirtualList')
    expect(events).toContain('cursorHistory')
    expect(events).toContain('cursorInput')
    expect(events).toContain('appliedCursor')
    expect(events).toContain('requestVersion')
    expect(events).toContain('previousPage')
    expect(events).toContain('appliedLimit')
    expect(events).toContain('normalizeLimit')
    expect(events).not.toMatch(/v-for="event in events"/)
    const core = readFileSync(join(SRC, 'api/core.ts'), 'utf8')
    expect(core).toContain('/v1/communications/page')
    expect(core).toContain('/audit/page')
  })

  it('exposes bounded sandbox log tail selection and truncated-state messaging', () => {
    const page = readFileSync(join(SRC, 'pages/SandboxesPage.vue'), 'utf8')
    expect(page).toContain('sandboxLogTail')
    expect(page).toContain(':value="1000"')
    expect(page).toContain('sandboxLogs[sandbox.name]?.truncated')
    expect(page).toContain('fetchSandboxLogs')
  })
})
