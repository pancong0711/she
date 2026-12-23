/** PWA navigation groups and hash-route tab registry. */

export type Tab =
  | 'dashboard'
  | 'topics'
  | 'history'
  | 'tasks'
  | 'events'
  | 'results'
  | 'agents'
  | 'teams'
  | 'backups'
  | 'approvals'
  | 'proposals'
  | 'authorizations'
  | 'grants'
  | 'execution-grants'
  | 'schedules'
  | 'workspaces'
  | 'sandboxes'
  | 'model-access'
  | 'chat'
  | 'migrate'
  | 'setup'
  | 'packages'
  | 'gateway'
  | 'settings'
  | 'help'

export interface NavTab {
  readonly id: Tab
  readonly label: string
}

export interface NavGroup {
  readonly label: string
  readonly tabs: readonly NavTab[]
}

export const NAV_GROUPS: readonly NavGroup[] = [
  { label: '工作台', tabs: [
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'chat', label: 'Chat' },
    { id: 'topics', label: 'Topics' },
    { id: 'tasks', label: 'Tasks / History' },
    { id: 'schedules', label: 'Schedules' },
  ] },
  { label: '协作', tabs: [
    { id: 'teams', label: 'Teams' },
    { id: 'backups', label: 'Group 备份' },
    { id: 'approvals', label: 'Approvals' },
    { id: 'proposals', label: 'Proposals' },
    { id: 'authorizations', label: 'Authorizations' },
    { id: 'results', label: 'Results' },
  ] },
  { label: '运行面', tabs: [
    { id: 'agents', label: 'Agents' },
    { id: 'sandboxes', label: 'Sandboxes' },
    { id: 'workspaces', label: 'Workspaces' },
  ] },
  { label: '接入', tabs: [
    { id: 'model-access', label: 'Model Access' },
    { id: 'gateway', label: 'Gateway' },
  ] },
  { label: '运维', tabs: [
    { id: 'setup', label: 'Install & Doctor' },
    { id: 'packages', label: 'Packages' },
    { id: 'migrate', label: 'Agent Migration' },
    { id: 'settings', label: 'Settings' },
    { id: 'help', label: 'Help' },
  ] },
]

/**
 * `events` is reached through the Tasks / History mode switch.
 * `history` is a legacy hash-route alias that still renders the same view.
 */
const HIDDEN_ROUTE_TABS: readonly NavTab[] = [
  { id: 'events', label: 'Events' },
  { id: 'history', label: 'History' },
  { id: 'grants', label: 'Grants' },
  { id: 'execution-grants', label: 'Run Grants' },
]

export const ROUTE_TABS: readonly NavTab[] = [...NAV_GROUPS.flatMap(group => group.tabs), ...HIDDEN_ROUTE_TABS]

export const TAB_LABELS: Readonly<Record<Tab, string>> = Object.fromEntries(
  ROUTE_TABS.map(tab => [tab.id, tab.label]),
) as Record<Tab, string>
