/** Kimi Code official config.toml [tools] policy merge. */

/** Kimi's official dispatch tools; disabling these only removes delegation. */
export const KIMI_NO_SUBAGENT_TOOLS = ['Agent', 'AgentSwarm'] as const

function parseStringArray(value: string): readonly string[] | undefined {
  try {
    const parsed = JSON.parse(value) as unknown
    if (Array.isArray(parsed) && parsed.every(item => typeof item === 'string')) return parsed
  } catch {
    // Fall back to simple single/double quoted element extraction for user-authored TOML.
  }
  const out: string[] = []
  for (const match of value.matchAll(/["']([^"']+)["']/g)) {
    const item = match[1]?.trim()
    if (item !== undefined && item !== '') out.push(item)
  }
  return out.length > 0 ? out : undefined
}

function mergeDisabledList(current: readonly string[], required: readonly string[]): readonly string[] {
  const merged = [...current]
  for (const tool of required) {
    if (!merged.includes(tool)) merged.push(tool)
  }
  return merged
}

/**
 * Merge official `[tools] disabled = [...]` into Kimi config.toml text.
 * Preserves user tables/comments and existing enabled/disabled values.
 */
export function mergeKimiToolsDisabledText(source: string, disabledTools: readonly string[] = KIMI_NO_SUBAGENT_TOOLS): string {
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const lines = source === '' ? [] : source.split(/\r?\n/)
  const headerIndex = lines.findIndex(line => /^\s*\[tools\]\s*(?:#.*)?$/.test(line))
  if (headerIndex < 0) {
    const trimmed = source.replace(/\s+$/, '')
    const block = `[tools]${eol}disabled = ${JSON.stringify(disabledTools)}`
    return trimmed === '' ? `${block}${eol}` : `${trimmed}${eol}${eol}${block}${eol}`
  }
  let tableEnd = lines.length
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    if (/^\s*\[/.test(lines[index] ?? '')) {
      tableEnd = index
      break
    }
  }
  const disabledIndex = lines.findIndex((line, index) => index > headerIndex && index < tableEnd && /^\s*disabled\s*=/.test(line))
  if (disabledIndex >= 0) {
    const line = lines[disabledIndex] ?? ''
    const match = /^(\s*disabled\s*=\s*)(.*?)(\s*(?:#.*)?)$/.exec(line)
    const current = parseStringArray(match?.[2] ?? '') ?? []
    const merged = mergeDisabledList(current, disabledTools)
    lines[disabledIndex] = `${match?.[1] ?? 'disabled = '}${JSON.stringify(merged)}${match?.[3] ?? ''}`
  } else {
    let insertAt = tableEnd
    while (insertAt > headerIndex + 1 && (lines[insertAt - 1] ?? '').trim() === '') insertAt -= 1
    lines.splice(insertAt, 0, `disabled = ${JSON.stringify(disabledTools)}`)
  }
  return `${lines.join(eol).replace(/\s+$/, '')}${eol}`
}
