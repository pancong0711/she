/** Shared SQLite repository helpers. */

export type SqlValue = string | number | null

export function parseJson<T>(value: string): T {
  return JSON.parse(value) as T
}
