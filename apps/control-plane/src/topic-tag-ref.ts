/**
 * Normalize a user-supplied Topic reference (`/tag <topic-id|title>`).
 *
 * Users frequently copy the Markdown-formatted ID from `/tag list` output
 * (`` `topic-...` ``) or wrap a title in quotes. Outer paired quotes/backticks
 * are presentation only, so strip one matching pair before ID/title lookup.
 * Topic IDs and titles remain case-sensitive for IDs and exact/case-insensitive
 * for titles as handled by the caller.
 */
export function normalizeTopicTagRef(ref: string): string {
  let trimmed = ref.trim()
  for (const [open, close] of [['`', '`'], ["'", "'"], ['"', '"'], ['“', '”'], ['‘', '’']] as const) {
    if (trimmed.length >= 2 && trimmed.startsWith(open) && trimmed.endsWith(close)) {
      trimmed = trimmed.slice(open.length, trimmed.length - close.length).trim()
      break
    }
  }
  return trimmed
}
