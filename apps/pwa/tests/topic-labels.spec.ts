import { describe, expect, it } from 'vitest'
import {
  addTopicTags,
  filterTopicsByQuery,
  removeTopicTag,
  splitTopicTags,
  topicOptionLabel,
} from '../src/topic-labels.js'

const topics = [
  { id: 'topic-1', title: 'Paper Project', status: 'active', tags: ['research', 'writing'] },
  { id: 'topic-2', title: 'Ops', status: 'paused', tags: ['release'] },
  { id: 'topic-3', title: 'Empty', status: 'archived' },
]

describe('Topic label helpers', () => {
  it('normalizes comma-separated Topic.tags edits without duplicates', () => {
    expect(splitTopicTags(' research, writing ,, research ')).toEqual(['research', 'writing'])
    expect(addTopicTags(['research'], 'writing, research, ops')).toEqual(['research', 'writing', 'ops'])
    expect(removeTopicTag(['research', 'writing'], 'research')).toEqual(['writing'])
  })

  it('filters Topic options by title, ID, status and Topic.tags', () => {
    expect(filterTopicsByQuery(topics, 'paper').map(topic => topic.id)).toEqual(['topic-1'])
    expect(filterTopicsByQuery(topics, 'release paused').map(topic => topic.id)).toEqual(['topic-2'])
    expect(filterTopicsByQuery(topics, 'topic-3').map(topic => topic.id)).toEqual(['topic-3'])
    expect(filterTopicsByQuery(topics, '')).toEqual(topics)
    expect(filterTopicsByQuery(topics, 'missing')).toEqual([])
  })

  it('renders a compact select label with status and tags', () => {
    expect(topicOptionLabel(topics[0]!)).toBe('Paper Project · topic-1 · #research #writing')
    expect(topicOptionLabel(topics[1]!)).toBe('Ops · topic-2 · paused · #release')
  })
})
