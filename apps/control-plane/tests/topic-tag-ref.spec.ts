import { describe, expect, it } from 'vitest'
import { normalizeTopicTagRef } from '../src/topic-tag-ref.js'

describe('normalizeTopicTagRef', () => {
  it('trims whitespace and strips one paired quote/backtick wrapper copied from command output', () => {
    expect(normalizeTopicTagRef('  topic-123  ')).toBe('topic-123')
    expect(normalizeTopicTagRef('`topic-123`')).toBe('topic-123')
    expect(normalizeTopicTagRef("'Paper Project'")).toBe('Paper Project')
    expect(normalizeTopicTagRef('"Paper Project"')).toBe('Paper Project')
    expect(normalizeTopicTagRef('“Paper Project”')).toBe('Paper Project')
    expect(normalizeTopicTagRef('` Paper Project `')).toBe('Paper Project')
  })

  it('does not strip unmatched wrappers or alter ordinary titles', () => {
    expect(normalizeTopicTagRef('`Paper Project')).toBe('`Paper Project')
    expect(normalizeTopicTagRef('Paper Project')).toBe('Paper Project')
  })
})
