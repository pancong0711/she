/** Cron/interval scheduling helpers with IANA timezone support. */

import type { Schedule, ScheduleTrigger } from '@she/core'

export class ScheduleTimeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScheduleTimeError'
  }
}

interface CronFields {
  readonly minutes: readonly number[]
  readonly hours: readonly number[]
  readonly daysOfMonth: readonly number[]
  readonly months: readonly number[]
  readonly daysOfWeek: readonly number[]
  readonly domRestricted: boolean
  readonly dowRestricted: boolean
}

interface ZonedParts {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly hour: number
  readonly minute: number
  readonly weekday: number
}

const MINUTE_MS = 60_000
const DAY_MS = 86_400_000
const MAX_CRON_SEARCH_DAYS = 370
const WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

function parseNumberField(raw: string, min: number, max: number, label: string): number[] {
  const result = new Set<number>()
  for (const item of raw.split(',')) {
    const token = item.trim()
    if (token === '') throw new ScheduleTimeError(`empty ${label} field item`)
    const [rangePart, stepPart, extra] = token.split('/')
    if (extra !== undefined) throw new ScheduleTimeError(`invalid ${label} field: ${token}`)
    const step = stepPart === undefined ? 1 : Number(stepPart)
    if (!Number.isSafeInteger(step) || step < 1) throw new ScheduleTimeError(`invalid ${label} step: ${token}`)
    let start: number
    let end: number
    if (rangePart === '*') {
      start = min
      end = max
    } else if (rangePart?.includes('-') === true) {
      const [left, right] = rangePart.split('-')
      start = Number(left)
      end = Number(right)
    } else {
      start = Number(rangePart)
      end = stepPart === undefined ? start : max
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < min || end > max || start > end) {
      throw new ScheduleTimeError(`invalid ${label} range: ${token}`)
    }
    for (let value = start; value <= end; value += step) result.add(value)
  }
  if (result.size === 0) throw new ScheduleTimeError(`${label} field must not be empty`)
  return [...result].sort((left, right) => left - right)
}

export function parseCronExpression(expression: string): CronFields {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) throw new ScheduleTimeError('cron expression must have exactly five fields')
  const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = fields as [string, string, string, string, string]
  const daysOfWeekRaw = parseNumberField(dowRaw, 0, 7, 'day-of-week').map(value => value === 7 ? 0 : value)
  const daysOfWeek = [...new Set(daysOfWeekRaw)].sort((left, right) => left - right)
  return {
    minutes: parseNumberField(minuteRaw, 0, 59, 'minute'),
    hours: parseNumberField(hourRaw, 0, 23, 'hour'),
    daysOfMonth: parseNumberField(domRaw, 1, 31, 'day-of-month'),
    months: parseNumberField(monthRaw, 1, 12, 'month'),
    daysOfWeek,
    domRestricted: domRaw !== '*',
    dowRestricted: dowRaw !== '*',
  }
}

export function validateTimezone(timezone: string): void {
  if (timezone.trim() === '') throw new ScheduleTimeError('timezone must not be empty')
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date())
  } catch {
    throw new ScheduleTimeError(`invalid timezone: ${timezone}`)
  }
}

function zonedParts(instant: number, timezone: string): ZonedParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  })
  const values: Record<string, string> = {}
  for (const part of formatter.formatToParts(new Date(instant))) {
    if (part.type !== 'literal') values[part.type] = part.value
  }
  const weekday = WEEKDAY_INDEX[values.weekday ?? '']
  if (weekday === undefined) throw new ScheduleTimeError(`cannot resolve weekday in timezone ${timezone}`)
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    weekday,
  }
}

function dayMatches(fields: CronFields, dayOfMonth: number, weekday: number): boolean {
  const domMatch = fields.daysOfMonth.includes(dayOfMonth)
  const dowMatch = fields.daysOfWeek.includes(weekday)
  if (fields.domRestricted && fields.dowRestricted) return domMatch || dowMatch
  return domMatch && dowMatch
}

function offsetAt(instant: number, timezone: string): number {
  const parts = zonedParts(instant, timezone)
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)
  return asUtc - Math.floor(instant / MINUTE_MS) * MINUTE_MS
}

function localToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): number | undefined {
  const naive = Date.UTC(year, month - 1, day, hour, minute)
  let candidate = naive - offsetAt(naive, timezone)
  const firstOffset = offsetAt(candidate, timezone)
  candidate = naive - firstOffset
  const secondOffset = offsetAt(candidate, timezone)
  if (secondOffset !== firstOffset) candidate = naive - secondOffset
  const roundTrip = zonedParts(candidate, timezone)
  if (roundTrip.year !== year || roundTrip.month !== month || roundTrip.day !== day
    || roundTrip.hour !== hour || roundTrip.minute !== minute) return undefined
  return candidate
}

/** Next cron occurrence strictly after `after`, or null within the search horizon. */
export function nextCronOccurrence(expression: string, timezone: string, after: number): number | null {
  const fields = parseCronExpression(expression)
  validateTimezone(timezone)
  const start = Math.floor(after / MINUTE_MS) * MINUTE_MS + MINUTE_MS
  const first = zonedParts(start, timezone)
  const firstDayUtc = Date.UTC(first.year, first.month - 1, first.day)
  for (let dayOffset = 0; dayOffset <= MAX_CRON_SEARCH_DAYS; dayOffset += 1) {
    // Anchor at local noon so DST transitions never shift the inspected calendar day.
    const dayProbe = firstDayUtc + dayOffset * DAY_MS + 12 * 60 * MINUTE_MS
    const date = zonedParts(dayProbe, timezone)
    if (!fields.months.includes(date.month) || !dayMatches(fields, date.day, date.weekday)) continue
    for (const hour of fields.hours) {
      for (const minute of fields.minutes) {
        const candidate = localToUtc(date.year, date.month, date.day, hour, minute, timezone)
        if (candidate !== undefined && candidate >= start) return candidate
      }
    }
  }
  return null
}

export function validateScheduleTrigger(trigger: ScheduleTrigger, now: number): void {
  if (trigger.type === 'once') {
    if (!Number.isSafeInteger(trigger.at) || trigger.at < 1) throw new ScheduleTimeError('once trigger at must be a positive epoch millisecond value')
    if (trigger.at <= now) throw new ScheduleTimeError('once trigger at must be in the future')
    return
  }
  if (trigger.type === 'interval') {
    if (!Number.isSafeInteger(trigger.everyMs) || trigger.everyMs < 1_000) {
      throw new ScheduleTimeError('interval everyMs must be an integer of at least 1000')
    }
    if (trigger.startAt !== undefined && (!Number.isSafeInteger(trigger.startAt) || trigger.startAt <= now)) {
      throw new ScheduleTimeError('interval startAt must be in the future')
    }
    return
  }
  parseCronExpression(trigger.expression)
  validateTimezone(trigger.timezone)
}

/** Compute the first occurrence strictly after `after`, or null for completed one-shot schedules. */
export function nextScheduleRunAt(trigger: ScheduleTrigger, after: number, now: number): number | null {
  if (trigger.type === 'once') return trigger.at > after ? trigger.at : null
  if (trigger.type === 'interval') {
    if (trigger.startAt !== undefined && trigger.startAt > after) return trigger.startAt
    const anchor = trigger.startAt ?? after
    let next = anchor + trigger.everyMs
    if (next <= after) {
      const skipped = Math.floor((after - next) / trigger.everyMs) + 1
      next += skipped * trigger.everyMs
    }
    if (next <= now) next += (Math.floor((now - next) / trigger.everyMs) + 1) * trigger.everyMs
    return next
  }
  return nextCronOccurrence(trigger.expression, trigger.timezone, Math.max(after, now))
}

/**
 * Resolve the next due occurrence.
 *
 * For recurring schedules this advances to a future occurrence. One-shot
 * schedules stay on their due timestamp until dispatched.
 */
export function nextScheduleRunAfter(schedule: Schedule, now: number): number | null {
  if (schedule.trigger.type === 'once') return schedule.trigger.at > now ? schedule.trigger.at : schedule.trigger.at
  return nextScheduleRunAt(schedule.trigger, now, now)
}
