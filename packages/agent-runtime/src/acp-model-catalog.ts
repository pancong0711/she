/** Shared ACP model value parsing, catalog extraction and view projection. */

import type { AgentModelOptionView, AgentModelRef } from '@she/protocol'
import { objectValue, stringValue } from './acp-protocol.js'

export interface AcpParsedModel {
  readonly providerId: string
  readonly modelId: string
  readonly variant?: string
}

export interface AcpModelChoice extends AcpParsedModel {
  readonly name: string
  /** Raw ACP config value used to select this model. */
  readonly value: string
}

export interface AcpModelCatalog {
  readonly choices: readonly AcpModelChoice[]
  readonly current?: AcpParsedModel
}

export type AcpModelValueParser = (value: string, group?: string) => AcpParsedModel | undefined

function normalizeVariant(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function parseLegacyModelTuple(value: string): AcpParsedModel | undefined {
  const parts = value.split(':')
  if (parts[0] !== 'm') return undefined
  try {
    if (parts.length === 4 && parts[3] === 'u') {
      const providerId = decodeURIComponent(parts[1] ?? '')
      const modelId = decodeURIComponent(parts[2] ?? '')
      return providerId !== '' && modelId !== '' ? { providerId, modelId } : undefined
    }
    if (parts.length === 5 && parts[3] === 'v') {
      const providerId = decodeURIComponent(parts[1] ?? '')
      const modelId = decodeURIComponent(parts[2] ?? '')
      const variant = normalizeVariant(decodeURIComponent(parts[4] ?? ''))
      if (providerId === '' || modelId === '') return undefined
      return { providerId, modelId, ...(variant === undefined ? {} : { variant }) }
    }
  } catch {
    return undefined
  }
  return undefined
}

/**
 * Parse model config values observed across ACP harnesses:
 * - JSON tuple `["provider","model"]` (legacy dsh config options)
 * - legacy `m:<provider>:<model>:u|v[:<variant>]`
 * - grouped `model(provider)` (Qwen)
 * - `provider/model[#variant]` (Kimi/MCode/dsh)
 */
export function parseAcpModelValue(value: string, group?: string): AcpParsedModel | undefined {
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  if (trimmed.startsWith('[') || trimmed.startsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (Array.isArray(parsed) && typeof parsed[0] === 'string' && typeof parsed[1] === 'string') {
        const providerId = parsed[0].trim()
        const modelId = parsed[1].trim()
        return providerId === '' || modelId === '' ? undefined : { providerId, modelId }
      }
      if (typeof parsed === 'string' && parsed.trim() !== '') return parseAcpModelValue(parsed, group)
    } catch {
      // Fall through to the plain value formats below.
    }
  }
  const legacy = parseLegacyModelTuple(trimmed)
  if (legacy !== undefined) return legacy
  const grouped = /^(.*)\(([^()]+)\)$/.exec(trimmed)
  if (grouped?.[1] !== undefined && grouped[2] !== undefined) {
    const modelId = grouped[1].trim()
    const providerId = grouped[2].trim()
    if (modelId !== '' && providerId !== '') return { providerId, modelId }
  }
  let base = trimmed
  let variant: string | undefined
  const hash = trimmed.lastIndexOf('#')
  if (hash > 0 && hash < trimmed.length - 1) {
    base = trimmed.slice(0, hash)
    variant = normalizeVariant(trimmed.slice(hash + 1))
  }
  const slash = base.indexOf('/')
  if (slash > 0 && slash < base.length - 1) {
    return {
      providerId: base.slice(0, slash),
      modelId: base.slice(slash + 1),
      ...(variant === undefined ? {} : { variant }),
    }
  }
  return {
    providerId: group ?? 'acp',
    modelId: base,
    ...(variant === undefined ? {} : { variant }),
  }
}

/**
 * Parse a harness value that is a bare model id without a provider prefix.
 *
 * Codex and Claude Code ACP expose the provider's `model.id` directly. Hosted
 * gateways commonly use ids such as `MiniMax/minimax-m4`, so splitting on the
 * first slash would silently truncate the model id before SHE reconciles it
 * against the Provider Route catalog.
 */
export function parseAcpPlainModelValue(value: string, group?: string): AcpParsedModel | undefined {
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  return { providerId: group ?? 'acp', modelId: trimmed }
}

/** Extract choices from an ACP `configOptions` model select. */
export function acpModelChoicesFromConfigOptions(
  configOptions: readonly unknown[],
  parseValue: AcpModelValueParser = parseAcpModelValue,
): readonly AcpModelChoice[] {
  const model = configOptions.flatMap(item => {
    const option = objectValue(item)
    return option !== undefined && option.id === 'model' && option.category === 'model' ? [option] : []
  })[0]
  if (model === undefined || !Array.isArray(model.options)) return []
  const choices: AcpModelChoice[] = []
  for (const item of model.options) {
    const record = objectValue(item)
    if (record === undefined) continue
    if (Array.isArray(record.options)) {
      const group = stringValue(record.group)
      for (const nested of record.options) {
        const nestedRecord = objectValue(nested)
        const value = stringValue(nestedRecord?.value)
        const parsed = value === undefined ? undefined : parseValue(value, group)
        if (value === undefined || parsed === undefined) continue
        choices.push({ ...parsed, name: stringValue(nestedRecord?.name) ?? parsed.modelId, value })
      }
      continue
    }
    const value = stringValue(record.value)
    const parsed = value === undefined ? undefined : parseValue(value)
    if (value === undefined || parsed === undefined) continue
    choices.push({ ...parsed, name: stringValue(record.name) ?? parsed.modelId, value })
  }
  return choices
}

/** Extract choices from MCode-style `models.availableModels`. */
export function acpModelChoicesFromAvailableModels(
  record: Record<string, unknown> | undefined,
  parseValue: AcpModelValueParser = parseAcpModelValue,
): readonly AcpModelChoice[] {
  const models = objectValue(record?.models)
  if (models === undefined || !Array.isArray(models.availableModels)) return []
  const choices: AcpModelChoice[] = []
  for (const item of models.availableModels) {
    const entry = objectValue(item)
    const value = stringValue(entry?.modelId)
    const parsed = value === undefined ? undefined : parseValue(value)
    if (value === undefined || parsed === undefined) continue
    choices.push({ ...parsed, name: stringValue(entry?.name) ?? parsed.modelId, value })
  }
  return choices
}

export function acpModelCatalogFromResponse(
  record: Record<string, unknown> | undefined,
  configOptions: readonly unknown[],
  parseValue: AcpModelValueParser = parseAcpModelValue,
): AcpModelCatalog {
  const fromOptions = acpModelChoicesFromConfigOptions(configOptions, parseValue)
  const choices = fromOptions.length > 0
    ? fromOptions
    : acpModelChoicesFromAvailableModels(record, parseValue)
  const modelOption = configOptions.flatMap(item => {
    const option = objectValue(item)
    return option !== undefined && option.id === 'model' && option.category === 'model' ? [option] : []
  })[0]
  const configuredValue = stringValue(modelOption?.currentValue)
  const models = objectValue(record?.models)
  const currentValue = configuredValue ?? stringValue(models?.currentModelId)
  const current = currentValue === undefined ? undefined : parseValue(currentValue)
  return {
    choices,
    ...(current === undefined ? {} : { current }),
  }
}

/** Group choices into model views, collecting variants per provider/model. */
export function acpModelViews(choices: readonly AcpModelChoice[]): readonly AgentModelOptionView[] {
  const grouped = new Map<string, {
    readonly providerId: string
    readonly modelId: string
    readonly name: string
    readonly variants: string[]
  }>()
  for (const choice of choices) {
    const key = `${choice.providerId}\u0000${choice.modelId}`
    let item = grouped.get(key)
    if (item === undefined) {
      item = { providerId: choice.providerId, modelId: choice.modelId, name: choice.name, variants: [] }
      grouped.set(key, item)
    }
    if (choice.variant !== undefined && !item.variants.includes(choice.variant)) item.variants.push(choice.variant)
  }
  return [...grouped.values()].map(item => ({
    providerId: item.providerId,
    modelId: item.modelId,
    name: item.name,
    variants: item.variants,
  }))
}

function selectAcpModelVariant(
  candidates: readonly AcpModelChoice[],
  model: AgentModelRef,
): AcpModelChoice | undefined {
  if (candidates.length === 0) return undefined
  const requestedVariant = model.variant ?? model.effort
  if (requestedVariant !== undefined && requestedVariant !== '') {
    return candidates.find(choice => choice.variant === requestedVariant) ?? candidates[0]
  }
  return candidates.find(choice => choice.variant === undefined) ?? candidates[0]
}

export function selectAcpModelChoice(
  choices: readonly AcpModelChoice[],
  model: AgentModelRef,
): AcpModelChoice | undefined {
  const candidates = choices.filter(choice => choice.providerId === model.providerId && choice.modelId === model.modelId)
  if (candidates.length > 0) return selectAcpModelVariant(candidates, model)
  // SHE normalizes model-proxy providers to `she-proxy` / `she-proxy-<route>`
  // for display and selection, while some ACP harnesses (Codex for example)
  // still report their upstream provider (such as `openai`) in configOptions.
  // When the model id identifies exactly one upstream provider, the raw ACP
  // choice value is still the authoritative value sent to the harness.
  if (model.providerId === 'she-proxy' || model.providerId.startsWith('she-proxy-')) {
    const byModel = choices.filter(choice => choice.modelId === model.modelId)
    const providers = new Set(byModel.map(choice => choice.providerId))
    if (providers.size === 1) return selectAcpModelVariant(byModel, model)
    // A plain harness value such as Codex's `gemini-4-carbon` can still be
    // matched directly even if other choices encode a provider prefix and
    // produce several parsed provider ids for the same model suffix.
    const byRawValue = byModel.filter(choice => choice.value === model.modelId)
    if (byRawValue.length === 1) return selectAcpModelVariant(byRawValue, model)
  }
  return undefined
}

export function parsedModelToRef(model: AcpParsedModel): AgentModelRef {
  return {
    providerId: model.providerId,
    modelId: model.modelId,
    ...(model.variant === undefined ? {} : { variant: model.variant }),
  }
}
