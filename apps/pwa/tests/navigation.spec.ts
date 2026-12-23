import { describe, expect, it } from 'vitest'
import { NAV_GROUPS, ROUTE_TABS, TAB_LABELS } from '../src/navigation'
import { parseHashRoute } from '../src/route'

describe('PWA navigation registry', () => {
  it('keeps visible navigation IDs unique', () => {
    const ids = NAV_GROUPS.flatMap(group => group.tabs.map(tab => tab.id))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('registers visible and deep-link-only routes with labels', () => {
    const ids = ROUTE_TABS.map(tab => tab.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual(expect.arrayContaining(['tasks', 'events', 'history', 'proposals']))
    expect(Object.keys(TAB_LABELS).sort()).toEqual([...ids].sort())
  })

  it('parses task and event deep links that are not in the visible nav directly', () => {
    const validTabs = ROUTE_TABS.map(tab => tab.id)
    expect(parseHashRoute('#/tasks/task-1', validTabs)).toEqual({ tab: 'tasks', id: 'task-1' })
    expect(parseHashRoute('#/events', validTabs)).toEqual({ tab: 'events' })
    expect(parseHashRoute('#/history/task-1', validTabs)).toEqual({ tab: 'history', id: 'task-1' })
  })
})
