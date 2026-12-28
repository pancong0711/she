/** Pure helpers for Topic labels and `Topic.tags` metadata. */

export interface TopicLabelLike {
  readonly id: string
  readonly title: string
  readonly status?: string
  readonly tags?: readonly string[]
}

/** Split a comma-separated tag input, trimming and de-duplicating entries. */
export function splitTopicTags(value: string): readonly string[] {
  return [...new Set(value
    .normalize('NFKC')
    .split(',')
    .map(tag => tag.trim())
    .filter(tag => tag !== ''))]
}

/** Append one or more comma-separated tags without creating duplicates. */
export function addTopicTags(existing: readonly string[], input: string): readonly string[] {
  const next = [...existing]
  const seen = new Set(next)
  for (const tag of splitTopicTags(input)) {
    if (seen.has(tag)) continue
    seen.add(tag)
    next.push(tag)
  }
  return next
}

export function removeTopicTag(existing: readonly string[], tag: string): readonly string[] {
  return existing.filter(item => item !== tag)
}

/**
 * Filter Topic options by title, ID, status and `Topic.tags`. Tokens are ANDed
 * and normalized case-insensitively so a large Topic picker stays searchable.
 */
export function filterTopicsByQuery<T extends TopicLabelLike>(
  topics: readonly T[],
  query: string,
): readonly T[] {
  const tokens = query
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(token => token !== '')
  if (tokens.length === 0) return topics
  return topics.filter(topic => {
    const haystack = [
      topic.id,
      topic.title,
      topic.status ?? '',
      ...(topic.tags ?? []),
    ].join('\n').normalize('NFKC').toLowerCase()
    return tokens.every(token => haystack.includes(token))
  })
}

/** Build a compact Topic select label including status and Topic.tags. */
export function topicOptionLabel(topic: TopicLabelLike): string {
  const tags = topic.tags === undefined || topic.tags.length === 0 ? '' : ` · #${topic.tags.join(' #')}`
  const status = topic.status === undefined || topic.status === 'active' ? '' : ` · ${topic.status}`
  return `${topic.title} · ${topic.id}${status}${tags}`
}
