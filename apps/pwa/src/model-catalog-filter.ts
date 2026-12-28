/** Pure filtering helpers for the Model Access model catalog. */

import type { HostCredentialModelEntry } from './api/companion'

export type ModelSelectionFilter = 'all' | 'selected' | 'unselected'

export interface ModelCatalogFilterState {
  readonly query: string
  readonly selection: ModelSelectionFilter
  /** `all` or a prefix produced by `modelPrefixOf`. */
  readonly prefix: string
}

export interface ModelPrefixOption {
  readonly prefix: string
  /** Number of models in the current catalog with this prefix. */
  readonly count: number
}

export const MODEL_PREFIX_ALL = 'all'

/**
 * Normalize a free-text search query. Whitespace-separated tokens are ANDed;
 * NFKC handles full-width characters commonly produced by IME input.
 */
export function normalizeModelQuery(query: string): readonly string[] {
  return query
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(token => token !== '')
}

/**
 * Heuristic namespace for a model ID. This is a display/search convenience,
 * not a claim about provider capabilities:
 * - `anthropic/claude-sonnet` -> `anthropic`
 * - `MiniMax/minimax-m4` -> `minimax`
 * - `gpt-4o` -> `gpt`
 * - `qwen3-max` -> `qwen3`
 */
export function modelPrefixOf(id: string): string {
  const normalized = id.normalize('NFKC').trim().toLowerCase()
  if (normalized === '') return 'other'
  const slash = normalized.indexOf('/')
  if (slash > 0) return normalized.slice(0, slash)
  const separator = normalized.search(/[-_.:\s]/)
  if (separator > 0) return normalized.slice(0, separator)
  return normalized
}

export function modelPrefixOptions(models: readonly HostCredentialModelEntry[]): readonly ModelPrefixOption[] {
  const counts = new Map<string, number>()
  for (const model of models) {
    const prefix = modelPrefixOf(model.id)
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([prefix, count]) => ({ prefix, count }))
    .sort((left, right) => right.count - left.count || left.prefix.localeCompare(right.prefix))
}

function matchesQuery(model: HostCredentialModelEntry, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true
  const id = model.id.normalize('NFKC').toLowerCase()
  const name = model.name?.normalize('NFKC').toLowerCase() ?? ''
  return tokens.every(token => id.includes(token) || name.includes(token))
}

export function filterModelCatalog(
  models: readonly HostCredentialModelEntry[],
  filter: ModelCatalogFilterState,
  allowedModels: readonly string[],
): readonly HostCredentialModelEntry[] {
  const tokens = normalizeModelQuery(filter.query)
  const allowed = new Set(allowedModels)
  const prefix = filter.prefix.trim().toLowerCase()
  return models.filter(model => {
    if (!matchesQuery(model, tokens)) return false
    if (prefix !== '' && prefix !== MODEL_PREFIX_ALL && modelPrefixOf(model.id) !== prefix) return false
    if (filter.selection === 'selected') return allowed.has(model.id)
    if (filter.selection === 'unselected') return !allowed.has(model.id)
    return true
  })
}

/** Add every currently filtered model to the allowlist without dropping others. */
export function selectFilteredModelIds(
  allowedModels: readonly string[],
  filteredModels: readonly HostCredentialModelEntry[],
): readonly string[] {
  const next = [...allowedModels]
  const seen = new Set(next)
  for (const model of filteredModels) {
    if (seen.has(model.id)) continue
    seen.add(model.id)
    next.push(model.id)
  }
  return next
}

/** Remove only the currently filtered models from the allowlist. */
export function unselectFilteredModelIds(
  allowedModels: readonly string[],
  filteredModels: readonly HostCredentialModelEntry[],
): readonly string[] {
  const remove = new Set(filteredModels.map(model => model.id))
  return allowedModels.filter(id => !remove.has(id))
}

export function clampModelPage(page: number, pageCount: number): number {
  if (!Number.isFinite(page) || page < 1) return 1
  if (pageCount < 1) return 1
  return Math.min(Math.floor(page), pageCount)
}
