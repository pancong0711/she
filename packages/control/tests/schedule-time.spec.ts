import { describe, expect, it } from 'vitest'
import {
  nextCronOccurrence,
  nextScheduleRunAt,
  parseCronExpression,
  ScheduleTimeError,
  validateScheduleTrigger,
} from '@she/control'

describe('schedule time helpers', () => {
  it('parses five-field cron expressions including ranges, lists and steps', () => {
    const fields = parseCronExpression('*/15 8-10 1,15 * 1-5')
    expect(fields.minutes).toEqual([0, 15, 30, 45])
    expect(fields.hours).toEqual([8, 9, 10])
    expect(fields.daysOfMonth).toEqual([1, 15])
    expect(fields.daysOfWeek).toEqual([1, 2, 3, 4, 5])
    expect(() => parseCronExpression('* * *')).toThrow(ScheduleTimeError)
  })

  it('computes the next cron occurrence in an IANA timezone', () => {
    const after = Date.parse('2026-01-02T00:00:00.000Z') // 08:00 Asia/Shanghai, Friday
    const next = nextCronOccurrence('0 9 * * 1-5', 'Asia/Shanghai', after)
    expect(next).toBe(Date.parse('2026-01-02T01:00:00.000Z'))
  })

  it('supports UTC cron and rejects invalid timezones', () => {
    const after = Date.parse('2026-01-02T10:30:00.000Z')
    expect(nextCronOccurrence('45 10 * * *', 'UTC', after)).toBe(Date.parse('2026-01-02T10:45:00.000Z'))
    expect(() => nextCronOccurrence('0 9 * * *', 'Mars/Olympus', after)).toThrow(ScheduleTimeError)
  })

  it('computes interval occurrences without drifting forever into the past', () => {
    const now = 1_000_000
    const trigger = { type: 'interval' as const, everyMs: 60_000 }
    expect(nextScheduleRunAt(trigger, now - 1, now)).toBe(now + 59_999)
    expect(nextScheduleRunAt(trigger, now - 180_000, now)).toBe(now + 60_000)
  })

  it('validates one-shot, interval and cron trigger inputs', () => {
    expect(() => validateScheduleTrigger({ type: 'once', at: 100 }, 100)).toThrow(ScheduleTimeError)
    expect(() => validateScheduleTrigger({ type: 'interval', everyMs: 10 }, 100)).toThrow(ScheduleTimeError)
    expect(() => validateScheduleTrigger({ type: 'cron', expression: '0 9 * * *', timezone: 'UTC' }, 100)).not.toThrow()
  })
})
