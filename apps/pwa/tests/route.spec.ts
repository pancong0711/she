import { describe, expect, it } from 'vitest'
import { parseHashRoute, routeHash } from '../src/route'

const tabs = ['dashboard', 'topics', 'tasks', 'schedules'] as const

describe('PWA hash routes', () => {
  it('parses tab and entity deep links', () => {
    expect(parseHashRoute('#/topics/topic-1', tabs)).toEqual({ tab: 'topics', id: 'topic-1' })
    expect(parseHashRoute('#/tasks/task%201', tabs)).toEqual({ tab: 'tasks', id: 'task 1' })
    expect(routeHash('schedules', 'schedule/1')).toBe('#/schedules/schedule%2F1')
  })

  it('rejects unknown tabs, empty hashes and malformed encoding', () => {
    expect(parseHashRoute('', tabs)).toBeUndefined()
    expect(parseHashRoute('#/unknown', tabs)).toBeUndefined()
    expect(parseHashRoute('#/tasks/%E0%A4%A', tabs)).toBeUndefined()
  })
})
