/** Kimi Code config.toml writer: provider/model merge + official [tools] policy. */

import { join } from 'node:path'
import type { SandboxModelProxyAgentConfigView } from '@she/protocol'
import { readConfigText, writeConfigText } from './config-io.js'
import type { ModelProxyWriterContext, ResolvedAgentModelRoute } from './types.js'

const KIMI_NO_SUBAGENT_TOOLS = ['Agent', 'AgentSwarm'] as const

function tomlString(value: string): string {
  return JSON.stringify(value)
}

function parseStringArray(value: string): readonly string[] | undefined {
  try {
    const parsed = JSON.parse(value) as unknown
    if (Array.isArray(parsed) && parsed.every(item => typeof item === 'string')) return parsed
  } catch {
    // Support simple quoted literals in user-authored TOML.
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

/** Idempotently merge official `[tools] disabled` into Kimi config.toml text. */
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

function managedProviderKey(value: string): boolean {
  return value === 'she-proxy' || value.startsWith('she-proxy-')
}

function isManagedKimiTable(header: string): boolean {
  const provider = /^\[\s*providers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([^\s\]]+))\s*\]$/.exec(header)
  if (provider !== null) {
    const key = provider[1] ?? provider[2] ?? provider[3] ?? ''
    return managedProviderKey(key)
  }
  const model = /^\[\s*models\s*\.\s*(?:"([^"]+)"|'([^']+)'|([^\s\]]+))\s*\]$/.exec(header)
  if (model !== null) {
    const key = model[1] ?? model[2] ?? model[3] ?? ''
    const slash = key.indexOf('/')
    return slash > 0 && managedProviderKey(key.slice(0, slash))
  }
  return false
}

function stripManagedKimiTables(source: string): string {
  const lines = source.split(/\r?\n/)
  const out: string[] = []
  let skipping = false
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      skipping = isManagedKimiTable(trimmed)
      if (!skipping) out.push(line)
      continue
    }
    if (!skipping) out.push(line)
  }
  return out.join('\n')
}

function ensureKimiRootDefaultModel(source: string, desired: string): { readonly text: string; readonly preserved?: string } {
  const lines = source.split(/\r?\n/)
  let firstTable = lines.findIndex(line => line.trim().startsWith('['))
  if (firstTable < 0) firstTable = lines.length
  let defaultIndex = -1
  let currentValue: string | undefined
  for (let index = 0; index < firstTable; index += 1) {
    const line = lines[index] ?? ''
    const match = /^\s*default_model\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s#]+))/.exec(line)
    if (match === null) continue
    defaultIndex = index
    currentValue = match[1] ?? match[2] ?? match[3] ?? ''
    break
  }
  if (defaultIndex >= 0) {
    if (currentValue === undefined || currentValue === '' || managedProviderKey(currentValue.split('/')[0] ?? '')) {
      lines[defaultIndex] = `default_model = ${tomlString(desired)}`
      return { text: lines.join('\n') }
    }
    return { text: lines.join('\n'), preserved: currentValue }
  }
  const prefix = `default_model = ${tomlString(desired)}`
  const next = lines.length === 0 || (lines.length === 1 && lines[0] === '')
    ? [prefix, '']
    : [prefix, ...lines]
  return { text: next.join('\n') }
}

function kimiProviderTable(route: ResolvedAgentModelRoute): readonly string[] {
  return [
    `[providers.${route.providerKey}]`,
    'type = "openai"',
    `base_url = ${tomlString(route.endpoint)}`,
    'api_key_env = "SHE_MODEL_PROXY_API_KEY"',
    '',
  ]
}

function kimiModelTable(route: ResolvedAgentModelRoute, model: string): readonly string[] {
  return [
    `[models.${tomlString(`${route.providerKey}/${model}`)}]`,
    `provider = ${tomlString(route.providerKey)}`,
    `model = ${tomlString(model)}`,
    '',
  ]
}

/** Merge all model-proxy routes plus official no-subagent tools policy into Kimi config.toml. */
export function mergeKimiConfigText(source: string, routes: readonly ResolvedAgentModelRoute[]): {
  readonly text: string
  readonly preservedDefaultModel?: string
} {
  const first = routes[0]!
  let text = stripManagedKimiTables(source).replace(/\s+$/, '')
  const root = ensureKimiRootDefaultModel(text, `${first.providerKey}/${first.models[0]!}`)
  text = root.text.replace(/\s+$/, '')
  text = mergeKimiToolsDisabledText(text === '' ? '' : `${text}\n`, KIMI_NO_SUBAGENT_TOOLS).replace(/\s+$/, '')
  const providerBlocks = routes.flatMap(route => [
    `# Managed by SHE. Provider ${route.providerKey} and its model aliases are owned by SHE; other providers/tools are preserved.`,
    ...kimiProviderTable(route),
    ...route.models.flatMap(model => kimiModelTable(route, model)),
  ]).join('\n').trimEnd()
  return {
    text: `${text}\n\n${providerBlocks}\n`,
    ...(root.preserved === undefined ? {} : { preservedDefaultModel: root.preserved }),
  }
}

export async function configureKimi(context: ModelProxyWriterContext): Promise<SandboxModelProxyAgentConfigView> {
  const path = join(context.input.homeRoot, '.kimi-code', 'config.toml')
  let current: { readonly exists: boolean; readonly text?: string }
  try {
    current = await readConfigText(path)
  } catch (error) {
    return {
      status: 'preserved', agentKind: 'kimi', path,
      detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
    }
  }
  try {
    const merged = mergeKimiConfigText(current.text ?? '', context.routes)
    await writeConfigText(path, merged.text)
    return {
      status: current.exists ? 'merged' : 'configured',
      agentKind: 'kimi',
      path,
      detail: merged.preservedDefaultModel === undefined
        ? `managed provider(s) ${context.routes.map(route => route.providerKey).join(', ')} and official [tools] disabled=["Agent","AgentSwarm"] configured`
        : `provider(s) merged and [tools] policy applied; existing default_model ${merged.preservedDefaultModel} preserved`,
    }
  } catch (error) {
    return {
      status: 'preserved', agentKind: 'kimi', path,
      detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
    }
  }
}
