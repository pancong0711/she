/** Non-secret provider configuration writers for sandbox agents using the model-proxy sidecar. */

import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SandboxModelProxyAgentConfigView } from '@she/protocol'

export interface AgentModelProxyConfigInput {
  readonly homeRoot: string
  readonly agentKind: string
  readonly endpoint: string
  readonly allowedModels?: readonly string[]
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function record(value: unknown): JsonRecord {
  return isRecord(value) ? value : {}
}

function uniqueModels(models: readonly string[] | undefined): readonly string[] {
  return [...new Set((models ?? []).map(model => model.trim()).filter(model => model !== ''))]
}

interface JsoncNode {
  readonly type: 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null'
  readonly start: number
  readonly end: number
  readonly value?: unknown
}

interface JsoncProperty {
  readonly key: string
  readonly keyStart: number
  readonly value: JsoncNode
  readonly start: number
  readonly end: number
  readonly hasCommaAfter: boolean
}

interface JsoncObjectNode extends JsoncNode {
  readonly type: 'object'
  readonly properties: readonly JsoncProperty[]
  readonly openBrace: number
  readonly closeBrace: number
}

interface JsoncArrayNode extends JsoncNode {
  readonly type: 'array'
  readonly items: readonly JsoncNode[]
  readonly openBracket: number
  readonly closeBracket: number
}

class JsoncParser {
  private position = 0

  constructor(private readonly source: string) {}

  parse(): JsoncNode {
    this.skipTrivia()
    const node = this.parseValue()
    this.skipTrivia()
    if (this.position !== this.source.length) throw new Error(`unexpected JSONC content at offset ${String(this.position)}`)
    return node
  }

  private parseValue(): JsoncNode {
    this.skipTrivia()
    const character = this.source[this.position]
    if (character === '{') return this.parseObject()
    if (character === '[') return this.parseArray()
    if (character === '"') return this.parseString()
    if (character === 't' && this.source.startsWith('true', this.position)) {
      const start = this.position
      this.position += 4
      return { type: 'boolean', start, end: this.position, value: true }
    }
    if (character === 'f' && this.source.startsWith('false', this.position)) {
      const start = this.position
      this.position += 5
      return { type: 'boolean', start, end: this.position, value: false }
    }
    if (character === 'n' && this.source.startsWith('null', this.position)) {
      const start = this.position
      this.position += 4
      return { type: 'null', start, end: this.position, value: null }
    }
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(this.source.slice(this.position))
    if (match === null) throw new Error(`invalid JSONC value at offset ${String(this.position)}`)
    const start = this.position
    this.position += match[0].length
    return { type: 'number', start, end: this.position, value: Number(match[0]) }
  }

  private parseString(): JsoncNode {
    const start = this.position
    this.position += 1
    let escaped = false
    while (this.position < this.source.length) {
      const character = this.source[this.position]
      this.position += 1
      if (escaped) {
        escaped = false
        continue
      }
      if (character === '\\') {
        escaped = true
        continue
      }
      if (character === '"') {
        let value: unknown
        try {
          value = JSON.parse(this.source.slice(start, this.position))
        } catch {
          throw new Error(`invalid JSONC string at offset ${String(start)}`)
        }
        return { type: 'string', start, end: this.position, value }
      }
      if (character !== undefined && character.charCodeAt(0) < 0x20) throw new Error(`control character in JSONC string at offset ${String(start)}`)
    }
    throw new Error(`unterminated JSONC string at offset ${String(start)}`)
  }

  private parseObject(): JsoncObjectNode {
    const openBrace = this.position
    this.position += 1
    const properties: JsoncProperty[] = []
    while (true) {
      this.skipTrivia()
      if (this.source[this.position] === '}') {
        const closeBrace = this.position
        this.position += 1
        return { type: 'object', start: openBrace, end: this.position, openBrace, closeBrace, properties }
      }
      if (this.source[this.position] !== '"') throw new Error(`expected JSONC property name at offset ${String(this.position)}`)
      const keyStart = this.position
      const keyNode = this.parseString()
      const key = keyNode.value
      if (typeof key !== 'string') throw new Error('invalid JSONC property name')
      this.skipTrivia()
      if (this.source[this.position] !== ':') throw new Error(`expected ':' at offset ${String(this.position)}`)
      this.position += 1
      this.skipTrivia()
      const value = this.parseValue()
      this.skipTrivia()
      let hasCommaAfter = false
      if (this.source[this.position] === ',') {
        hasCommaAfter = true
        this.position += 1
      }
      properties.push({ key, keyStart, value, start: keyStart, end: value.end, hasCommaAfter })
    }
  }

  private parseArray(): JsoncArrayNode {
    const openBracket = this.position
    this.position += 1
    const items: JsoncNode[] = []
    while (true) {
      this.skipTrivia()
      if (this.source[this.position] === ']') {
        const closeBracket = this.position
        this.position += 1
        return { type: 'array', start: openBracket, end: this.position, openBracket, closeBracket, items }
      }
      items.push(this.parseValue())
      this.skipTrivia()
      if (this.source[this.position] === ',') {
        this.position += 1
        continue
      }
      if (this.source[this.position] !== ']') throw new Error(`expected ',' or ']' at offset ${String(this.position)}`)
    }
  }

  private skipTrivia(): void {
    while (this.position < this.source.length) {
      const character = this.source[this.position]
      if (character === '\uFEFF' || character === ' ' || character === '\t' || character === '\n' || character === '\r') {
        this.position += 1
        continue
      }
      if (character === '/' && this.source[this.position + 1] === '/') {
        this.position += 2
        while (this.position < this.source.length && this.source[this.position] !== '\n') this.position += 1
        continue
      }
      if (character === '/' && this.source[this.position + 1] === '*') {
        const end = this.source.indexOf('*/', this.position + 2)
        if (end < 0) throw new Error(`unterminated JSONC block comment at offset ${String(this.position)}`)
        this.position = end + 2
        continue
      }
      break
    }
  }
}

function parseJsoncObject(source: string): JsoncObjectNode {
  const node = new JsoncParser(source).parse()
  if (node.type !== 'object') throw new Error('agent config root must be a JSON object')
  return node as JsoncObjectNode
}

function singleProperty(object: JsoncObjectNode, key: string): JsoncProperty | undefined {
  const matches = object.properties.filter(property => property.key === key)
  if (matches.length > 1) throw new Error(`duplicate JSONC property: ${key}`)
  return matches[0]
}

function lineIndentAt(source: string, position: number): string {
  const lineStart = source.lastIndexOf('\n', Math.max(0, position - 1)) + 1
  return /^[ \t]*/.exec(source.slice(lineStart, position))?.[0] ?? ''
}

function indentMultiline(value: string, indent: string): string {
  return value.replace(/\n/g, `\n${indent}`)
}

function applyEdits(source: string, edits: readonly { readonly start: number; readonly end: number; readonly text: string }[]): string {
  let result = source
  for (const edit of [...edits].sort((left, right) => right.start - left.start || right.end - left.end)) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end)
  }
  return result
}

function insertObjectProperty(source: string, object: JsoncObjectNode, key: string, value: unknown): string {
  const parentIndent = lineIndentAt(source, object.start)
  const first = object.properties[0]
  let memberIndent = `${parentIndent}  `
  if (first !== undefined) {
    const firstLineStart = source.lastIndexOf('\n', Math.max(0, first.keyStart - 1)) + 1
    const prefix = source.slice(firstLineStart, first.keyStart)
    memberIndent = /^[ \t]*$/.test(prefix) ? prefix : `${parentIndent}  `
  }
  const valueText = indentMultiline(JSON.stringify(value, null, 2), memberIndent)
  const edits: { start: number; end: number; text: string }[] = []
  const last = object.properties[object.properties.length - 1]
  const commaAtCloseBrace = last !== undefined && !last.hasCommaAfter && last.value.end === object.closeBrace
  if (last !== undefined && !last.hasCommaAfter && !commaAtCloseBrace) {
    edits.push({ start: last.value.end, end: last.value.end, text: ',' })
  }
  const closeLineStart = source.lastIndexOf('\n', Math.max(0, object.closeBrace - 1)) + 1
  const closeLinePrefix = source.slice(closeLineStart, object.closeBrace)
  const closeOnOwnLine = /^[ \t]*$/.test(closeLinePrefix)
  const insertionStart = closeOnOwnLine ? closeLineStart : object.closeBrace
  edits.push({
    start: insertionStart,
    end: insertionStart,
    text: `${commaAtCloseBrace ? ',' : ''}${closeOnOwnLine ? '' : '\n'}${memberIndent}${JSON.stringify(key)}: ${valueText}\n${closeOnOwnLine ? '' : lineIndentAt(source, object.closeBrace)}`,
  })
  return applyEdits(source, edits)
}

function replacePropertyValue(source: string, property: JsoncProperty, value: unknown): string {
  const indent = lineIndentAt(source, property.keyStart)
  const valueText = indentMultiline(JSON.stringify(value, null, 2), indent)
  return applyEdits(source, [{ start: property.value.start, end: property.value.end, text: valueText }])
}

interface OpenCodeMergedText {
  readonly text: string
  readonly existingModel?: string
}

function mergeOpenCodeJsonc(source: string, endpoint: string, models: readonly string[]): OpenCodeMergedText {
  let text = source
  let root = parseJsoncObject(text)
  let providersProperty = singleProperty(root, 'providers')
  const provider = openCodeProvider(endpoint, models)
  if (providersProperty === undefined) {
    text = insertObjectProperty(text, root, 'providers', { 'she-proxy': provider })
    root = parseJsoncObject(text)
    providersProperty = singleProperty(root, 'providers')
  }
  if (providersProperty === undefined || providersProperty.value.type !== 'object') {
    throw new Error('OpenCode providers property must be an object')
  }
  const providers = providersProperty.value as JsoncObjectNode
  const existingProvider = singleProperty(providers, 'she-proxy')
  text = existingProvider === undefined
    ? insertObjectProperty(text, providers, 'she-proxy', provider)
    : replacePropertyValue(text, existingProvider, provider)

  root = parseJsoncObject(text)
  const modelProperty = singleProperty(root, 'model')
  const existingModel = typeof modelProperty?.value.value === 'string' ? modelProperty.value.value : undefined
  const managedModel = `she-proxy/${models[0]!}`
  if (modelProperty === undefined) {
    text = insertObjectProperty(text, root, 'model', managedModel)
  } else if (existingModel !== undefined && existingModel.startsWith('she-proxy/')) {
    text = replacePropertyValue(text, modelProperty, managedModel)
  }
  return { text, ...(existingModel === undefined ? {} : { existingModel }) }
}

async function readConfigText(path: string): Promise<{ readonly exists: boolean; readonly text?: string }> {
  let info
  try {
    info = await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false }
    throw error
  }
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('agent config path must be a regular file, not a symlink')
  if (info.size > 1024 * 1024) throw new Error('agent config is too large to manage safely')
  return { exists: true, text: await readFile(path, 'utf8') }
}

async function readJsonConfig(path: string): Promise<{ readonly exists: boolean; readonly value?: JsonRecord }> {
  const current = await readConfigText(path)
  if (!current.exists) return { exists: false }
  const parsed = JSON.parse(current.text ?? '') as unknown
  if (!isRecord(parsed)) throw new Error('agent config root must be a JSON object')
  return { exists: true, value: parsed }
}

async function writeJsonConfig(path: string, value: JsonRecord): Promise<void> {
  const directory = dirname(path)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmod(directory, 0o700).catch(() => undefined)
  const temporary = `${path}.she.${String(process.pid)}.${Date.now()}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
    await chmod(path, 0o600)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

async function writeConfigText(path: string, text: string): Promise<void> {
  const directory = dirname(path)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await chmod(directory, 0o700).catch(() => undefined)
  const temporary = `${path}.she.${String(process.pid)}.${Date.now()}.tmp`
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
    await chmod(path, 0o600)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

function openCodeProvider(endpoint: string, models: readonly string[]): JsonRecord {
  return {
    name: 'SHE Model Proxy',
    env: ['SHE_MODEL_PROXY_API_KEY'],
    package: '@opencode/ai/providers/openai-compatible',
    settings: { baseURL: endpoint },
    models: Object.fromEntries(models.map(model => [model, { name: model }])),
  }
}

async function configureOpenCode(input: AgentModelProxyConfigInput, models: readonly string[]): Promise<SandboxModelProxyAgentConfigView> {
  const path = join(input.homeRoot, '.config', 'opencode', 'opencode.jsonc')
  let current: { readonly exists: boolean; readonly text?: string }
  try {
    current = await readConfigText(path)
  } catch (error) {
    return {
      status: 'preserved', agentKind: 'opencode', path,
      detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
    }
  }
  if (current.exists) {
    let merged: OpenCodeMergedText
    try {
      merged = mergeOpenCodeJsonc(current.text ?? '', input.endpoint, models)
    } catch (error) {
      return {
        status: 'preserved', agentKind: 'opencode', path,
        detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
      }
    }
    await writeConfigText(path, merged.text)
    return {
      status: 'merged', agentKind: 'opencode', path,
      ...(merged.existingModel === undefined || merged.existingModel.startsWith('she-proxy/')
        ? { detail: 'JSONC comments and unknown fields preserved; managed she-proxy provider updated' }
        : { detail: `existing default model ${merged.existingModel} preserved; provider she-proxy was added` }),
    }
  }
  await writeConfigText(path, `${JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    model: `she-proxy/${models[0]!}`,
    providers: { 'she-proxy': openCodeProvider(input.endpoint, models) },
  }, null, 2)}\n`)
  return { status: 'configured', agentKind: 'opencode', path }
}

function qwenRoutes(endpoint: string, models: readonly string[]): readonly JsonRecord[] {
  return models.map(model => ({
    id: model,
    name: model,
    envKey: 'SHE_MODEL_PROXY_API_KEY',
    baseUrl: endpoint,
  }))
}

async function configureQwen(input: AgentModelProxyConfigInput, models: readonly string[]): Promise<SandboxModelProxyAgentConfigView> {
  const path = join(input.homeRoot, '.qwen', 'settings.json')
  let current: { readonly exists: boolean; readonly value?: JsonRecord }
  try {
    current = await readJsonConfig(path)
  } catch (error) {
    return {
      status: 'preserved', agentKind: 'qwen', path,
      detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
    }
  }
  const modelProviders = record(current.value?.modelProviders)
  const existingOpenAi = Array.isArray(modelProviders.openai)
    ? modelProviders.openai.filter(route => !(isRecord(route) && route.envKey === 'SHE_MODEL_PROXY_API_KEY'))
    : []
  const security = record(current.value?.security)
  const auth = record(security.auth)
  const model = record(current.value?.model)
  const next = {
    ...current.value,
    modelProviders: {
      ...modelProviders,
      openai: [...existingOpenAi, ...qwenRoutes(input.endpoint, models)],
    },
    security: {
      ...security,
      auth: { ...auth, selectedType: 'openai' },
    },
    model: { ...model, name: models[0]! },
  }
  await writeJsonConfig(path, next)
  return {
    status: current.exists ? 'merged' : 'configured',
    agentKind: 'qwen',
    path,
    ...(current.exists ? { detail: 'OpenAI-compatible routes were merged; other settings preserved' } : {}),
  }
}

function tomlString(value: string): string {
  return JSON.stringify(value)
}

function kimiConfigText(endpoint: string, models: readonly string[]): string {
  const lines = [
    '# Generated by SHE. Providers use the host-side model-proxy capability;',
    '# no provider API key or capability token is stored in this sandbox.',
    `default_model = ${tomlString(`she-proxy/${models[0]!}`)}`,
    '',
    '[providers.she-proxy]',
    'type = "openai"',
    `base_url = ${tomlString(endpoint)}`,
    'api_key_env = "SHE_MODEL_PROXY_API_KEY"',
    '',
  ]
  for (const model of models) {
    lines.push(
      `[models.${tomlString(`she-proxy/${model}`)}]`,
      'provider = "she-proxy"',
      `model = ${tomlString(model)}`,
      'max_context_size = 128000',
      '',
    )
  }
  return `${lines.join('\n')}\n`
}

async function configureKimi(input: AgentModelProxyConfigInput, models: readonly string[]): Promise<SandboxModelProxyAgentConfigView> {
  const path = join(input.homeRoot, '.kimi-code', 'config.toml')
  let current: { readonly exists: boolean; readonly text?: string }
  try {
    current = await readConfigText(path)
  } catch (error) {
    return {
      status: 'preserved', agentKind: 'kimi', path,
      detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
    }
  }
  if (current.exists) {
    return {
      status: 'preserved', agentKind: 'kimi', path,
      detail: 'existing Kimi config.toml was preserved; add a provider manually or use the non-secret SHE model-proxy binding',
    }
  }
  await writeConfigText(path, kimiConfigText(input.endpoint, models))
  return {
    status: 'configured', agentKind: 'kimi', path,
    detail: 'generated provider she-proxy with api_key_env=SHE_MODEL_PROXY_API_KEY',
  }
}

async function configurePi(input: AgentModelProxyConfigInput, models: readonly string[]): Promise<SandboxModelProxyAgentConfigView> {
  const path = join(input.homeRoot, '.pi', 'agent', 'models.json')
  let current: { readonly exists: boolean; readonly value?: JsonRecord }
  try {
    current = await readJsonConfig(path)
  } catch (error) {
    return {
      status: 'preserved', agentKind: 'pi', path,
      detail: `${error instanceof Error ? error.message : String(error)}; existing config was not modified`,
    }
  }
  const providers = record(current.value?.providers)
  const next = {
    ...current.value,
    providers: {
      ...providers,
      'she-proxy': {
        baseUrl: input.endpoint,
        api: 'openai-completions',
        apiKey: 'SHE_MODEL_PROXY_API_KEY',
        models: models.map(model => ({ id: model, name: model })),
      },
    },
  }
  await writeJsonConfig(path, next)
  return {
    status: current.exists ? 'merged' : 'configured',
    agentKind: 'pi',
    path,
    ...(current.exists ? { detail: 'she-proxy provider merged; other providers preserved' } : { detail: 'generated she-proxy provider' }),
  }
}

/** Writes a provider config when SHE knows the agent's native config format. */
export async function configureAgentForModelProxy(input: AgentModelProxyConfigInput): Promise<SandboxModelProxyAgentConfigView> {
  const agentKind = input.agentKind.trim().toLowerCase()
  const models = uniqueModels(input.allowedModels)
  const normalized = agentKind === 'qwen-code' || agentKind === 'qwen'
    ? 'qwen'
    : agentKind === 'kimi-code' || agentKind === 'kimicode'
      ? 'kimi'
      : agentKind === 'zcode-acp' || agentKind === 'zcode'
        ? 'zcode'
        : agentKind
  if (models.length === 0) {
    return {
      status: 'skipped', agentKind: normalized,
      detail: 'allowedModels is empty; use /home/agent/.config/she/model-proxy.json and SHE_MODEL_PROXY_* environment variables',
    }
  }
  try {
    if (normalized === 'opencode') return await configureOpenCode(input, models)
    if (normalized === 'qwen') return await configureQwen(input, models)
    if (normalized === 'kimi') return await configureKimi(input, models)
    if (normalized === 'pi') return await configurePi(input, models)
    if (normalized === 'dsh') {
      return {
        status: 'skipped', agentKind: normalized,
        detail: 'dsh profile configuration is deployment-specific; SHE sets OPENAI_*/DEEPSEEK_* non-secret proxy aliases and the model-proxy binding. A user profile patch may still be required.',
      }
    }
    if (normalized === 'hermes') {
      return {
        status: 'unsupported', agentKind: normalized,
        detail: 'Hermes must be fully provisioned during image build; provider routing remains upstream-specific. Use the non-secret model-proxy binding and environment variables.',
      }
    }
    if (normalized === 'zcode') {
      return {
        status: 'unsupported', agentKind: normalized,
        detail: 'zcode-acp is only a bridge and requires an external ZCode runtime plus ZCode credentials; it is not a standalone model-proxy sandbox agent',
      }
    }
    return {
      status: 'unsupported', agentKind: normalized,
      detail: 'no managed provider config writer for this agent kind',
    }
  } catch (error) {
    return {
      status: 'failed', agentKind: normalized,
      detail: error instanceof Error ? error.message : String(error),
    }
  }
}
