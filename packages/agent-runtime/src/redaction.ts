/** Best-effort redaction helpers for runtime diagnostics and process output. */

const SECRET_PATTERNS: readonly [RegExp, string][] = [
  [/(authorization\s*[:=]\s*bearer\s+)[^\s"',;]+/gi, '$1[REDACTED]'],
  [/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|secret)\s*[=:]\s*)[^\s"',;]+/gi, '$1[REDACTED]'],
  [/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[REDACTED]@'],
  [/((?:^|\s)-{1,2}(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|secret)(?:\s+|=))[^\s"',;]+/gim, '$1[REDACTED]'],
]

/**
 * Redact common command-line / header / URL credential forms from free text.
 *
 * This is a display and diagnostics guard, not a replacement for secret
 * scanning or avoiding secret material in the first place.
 */
export function redactSensitiveText(value: string, extraSecrets: readonly string[] = []): string {
  let result = value
  for (const [pattern, replacement] of SECRET_PATTERNS) result = result.replace(pattern, replacement)
  for (const secret of extraSecrets) {
    if (secret.trim() === '') continue
    result = result.split(secret).join('[REDACTED]')
  }
  return result
}
