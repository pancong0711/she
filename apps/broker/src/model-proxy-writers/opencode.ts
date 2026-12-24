/** OpenCode JSONC writer for model-proxy providers. */

import { join } from 'node:path'
import type { SandboxModelProxyAgentConfigView } from '@she/protocol'
import { readConfigText, writeConfigText } from './config-io.js'
import { isRecord, record, type JsonRecord, type ModelProxyWriterContext, type ResolvedAgentModelRoute } from './types.js'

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

function mergeOpenCodeJsonc(source: string, routes: readonly ResolvedAgentModelRoute[]): OpenCodeMergedText {
  let text = source
  let root = parseJsoncObject(text)
  let providersProperty = singleProperty(root, 'providers')
  const providerEntries = Object.fromEntries(routes.map(route => [
    route.providerKey,
    openCodeProvider(route.endpoint, route.models),
  ]))
  if (providersProperty === undefined) {
    text = insertObjectProperty(text, root, 'providers', providerEntries)
    root = parseJsoncObject(text)
    providersProperty = singleProperty(root, 'providers')
  }
  if (providersProperty === undefined || providersProperty.value.type !== 'object') {
    throw new Error('OpenCode providers property must be an object')
  }
  for (const [providerKey, provider] of Object.entries(providerEntries)) {
    let providers = providersProperty.value as JsoncObjectNode
    const existingProvider = singleProperty(providers, providerKey)
    text = existingProvider === undefined
      ? insertObjectProperty(text, providers, providerKey, provider)
      : replacePropertyValue(text, existingProvider, provider)
    root = parseJsoncObject(text)
    providersProperty = singleProperty(root, 'providers')
    if (providersProperty === undefined || providersProperty.value.type !== 'object') {
      throw new Error('OpenCode providers property must be an object')
    }
  }

  root = parseJsoncObject(text)
  const modelProperty = singleProperty(root, 'model')
  const existingModel = typeof modelProperty?.value.value === 'string' ? modelProperty.value.value : undefined
  const first = routes[0]!
  const managedModel = `${first.providerKey}/${first.models[0]!}`
  if (modelProperty === undefined) {
    text = insertObjectProperty(text, root, 'model', managedModel)
  } else if (existingModel !== undefined && (existingModel.startsWith('she-proxy/') || existingModel.startsWith('she-proxy-'))) {
    text = replacePropertyValue(text, modelProperty, managedModel)
  }
  return { text, ...(existingModel === undefined ? {} : { existingModel }) }
}

function openCodeProvider(endpoint: string, models: readonly string[], providerName = 'SHE Model Proxy'): JsonRecord {
  return {
    name: providerName,
    env: ['SHE_MODEL_PROXY_API_KEY'],
    package: '@opencode/ai/providers/openai-compatible',
    settings: { baseURL: endpoint },
    models: Object.fromEntries(models.map(model => [model, { name: model }])),
  }
}

function managedProviderKey(key: string): boolean {
  return key === 'she-proxy' || key.startsWith('she-proxy-')
}

function skipSpaceAndTabs(source: string, start: number): number {
  let cursor = start
  while (source[cursor] === ' ' || source[cursor] === '\t') cursor += 1
  return cursor
}

function removeJsoncProperty(source: string, object: JsoncObjectNode, property: JsoncProperty): string {
  const edits: Array<{ readonly start: number; readonly end: number; readonly text: string }> = []
  const lineStart = source.lastIndexOf('\n', Math.max(0, property.keyStart - 1)) + 1
  const linePrefix = source.slice(lineStart, property.keyStart)
  const removeWholeLine = /^[ \t]*$/.test(linePrefix)
  let start = removeWholeLine ? lineStart : property.keyStart
  let end = property.value.end
  let cursor = end
  while (source[cursor] === ' ' || source[cursor] === '\t') cursor += 1
  if (source[cursor] === ',') {
    cursor += 1
    end = cursor
  } else {
    const index = object.properties.indexOf(property)
    const previous = index > 0 ? object.properties[index - 1] : undefined
    if (previous !== undefined && previous.hasCommaAfter) {
      let comma = previous.value.end
      while (comma < property.keyStart && source[comma] !== ',') comma += 1
      if (source[comma] === ',') edits.push({ start: comma, end: comma + 1, text: '' })
    }
  }
  if (removeWholeLine) {
    let trailing = end
    while (source[trailing] === ' ' || source[trailing] === '\t') trailing += 1
    if (source[trailing] === '\r') trailing += 1
    if (source[trailing] === '\n') trailing += 1
    end = trailing
  } else if (start > property.keyStart) {
    start = property.keyStart
  }
  edits.push({ start, end, text: '' })
  return applyEdits(source, edits)
}

/**
 * Remove SHE-owned OpenCode provider entries and a managed default model from
 * an existing JSONC document while preserving comments and unrelated settings.
 */
export function cleanupOpenCodeConfigText(source: string): string {
  let text = source
  let removedManagedProvider = false
  let root = parseJsoncObject(text)
  while (true) {
    root = parseJsoncObject(text)
    const providersProperty = singleProperty(root, 'providers')
    if (providersProperty === undefined || providersProperty.value.type !== 'object') break
    const providers = providersProperty.value as JsoncObjectNode
    const managed = providers.properties.find(property => managedProviderKey(property.key))
    if (managed === undefined) break
    text = removeJsoncProperty(text, providers, managed)
    removedManagedProvider = true
  }
  root = parseJsoncObject(text)
  const modelProperty = singleProperty(root, 'model')
  if (modelProperty !== undefined
    && typeof modelProperty.value.value === 'string'
    && (modelProperty.value.value === 'she-proxy'
      || modelProperty.value.value.startsWith('she-proxy/')
      || modelProperty.value.value.startsWith('she-proxy-'))) {
    text = removeJsoncProperty(text, root, modelProperty)
  }
  root = parseJsoncObject(text)
  const providersProperty = singleProperty(root, 'providers')
  if (removedManagedProvider
    && providersProperty !== undefined
    && providersProperty.value.type === 'object'
    && (providersProperty.value as JsoncObjectNode).properties.length === 0) {
    // The provider map was created/emptied by SHE; do not leave an empty
    // `providers: {}` shell behind in a previously minimal user config.
    text = removeJsoncProperty(text, root, providersProperty)
  }
  parseJsoncObject(text)
  return text
}

export async function configureOpenCode(context: ModelProxyWriterContext): Promise<SandboxModelProxyAgentConfigView> {
  const input = context.input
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
      merged = mergeOpenCodeJsonc(current.text ?? '', context.routes)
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
  const routes = context.routes
  const first = routes[0]!
  await writeConfigText(path, `${JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    model: `${first.providerKey}/${first.models[0]!}`,
    providers: Object.fromEntries(routes.map(route => [
      route.providerKey,
      openCodeProvider(route.endpoint, route.models),
    ])),
  }, null, 2)}\n`)
  return { status: 'configured', agentKind: 'opencode', path }
}
