/** OpenAI Responses API request -> OpenAI Chat Completions request translation. */

type JsonObject = Record<string, unknown>

export interface ToolNameIdentity {
  readonly name: string
  readonly namespace?: string
}

export interface TranslatedChatRequest {
  readonly body: JsonObject
  readonly stream: boolean
  /** Maps flattened Chat function names back to Codex/Responses tool identities. */
  readonly toolNames: ReadonlyMap<string, ToolNameIdentity>
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function flatToolName(identity: ToolNameIdentity): string {
  return identity.namespace === undefined || identity.namespace === ''
    ? identity.name
    : `${identity.namespace}__${identity.name}`
}

function imageUrlFrom(part: JsonObject): string | undefined {
  const direct = asString(part.image_url) ?? asString(part.url)
  if (direct !== undefined) return direct
  const nested = isObject(part.image_url) ? asString(part.image_url.url) : undefined
  return nested
}

/** Convert Responses content parts into Chat Completions message content. */
function chatContentFromResponses(value: unknown): string | JsonObject[] | undefined {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) {
    if (!isObject(value)) return undefined
    return asString(value.text)
  }
  const parts: JsonObject[] = []
  let hasImage = false
  for (const raw of value) {
    if (typeof raw === 'string') {
      parts.push({ type: 'text', text: raw })
      continue
    }
    if (!isObject(raw)) continue
    const type = asString(raw.type)
    if (type === 'input_image' || type === 'image_url') {
      const url = imageUrlFrom(raw)
      if (url !== undefined && url !== '') {
        parts.push({ type: 'image_url', image_url: { url } })
        hasImage = true
      }
      continue
    }
    const text = asString(raw.text)
    if (text !== undefined && (type === undefined || type === 'input_text' || type === 'output_text' || type === 'text' || type === 'refusal')) {
      parts.push({ type: 'text', text })
    }
  }
  if (parts.length === 0) return ''
  if (!hasImage) {
    const texts = parts
      .map(part => part.type === 'text' ? asString(part.text) : undefined)
      .filter((text): text is string => text !== undefined)
    if (texts.length === parts.length) return texts.join('\n')
  }
  return parts
}

function systemContentParts(value: unknown): JsonObject[] {
  if (typeof value === 'string') return [{ type: 'text', text: value }]
  return Array.isArray(value) ? value.filter(isObject) : []
}

function mergeSystemContent(left: unknown, right: unknown): string | JsonObject[] {
  if (typeof left === 'string' && typeof right === 'string') return `${left}\n\n${right}`
  return [
    ...systemContentParts(left),
    { type: 'text', text: '\n\n' },
    ...systemContentParts(right),
  ]
}

/**
 * Strict Chat Completions gateways often accept only one system message.
 * Merge only adjacent system messages (including developer messages normalized
 * to system above) without reordering or crossing user/assistant/tool turns.
 */
function mergeAdjacentSystemMessages(messages: JsonObject[]): void {
  let write = 0
  for (const message of messages) {
    if (write > 0) {
      const previous = messages[write - 1]!
      if (previous.role === 'system' && message.role === 'system') {
        previous.content = mergeSystemContent(previous.content, message.content)
        continue
      }
    }
    messages[write] = message
    write += 1
  }
  messages.length = write
}

function outputTextFromResponses(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value.map(item => {
      if (typeof item === 'string') return item
      if (!isObject(item)) return JSON.stringify(item)
      const text = asString(item.text)
      if (text !== undefined) return text
      if (item.content !== undefined) return outputTextFromResponses(item.content)
      return JSON.stringify(item)
    }).join('\n')
  }
  if (isObject(value)) {
    const text = asString(value.text)
    if (text !== undefined) return text
    if (value.content !== undefined) return outputTextFromResponses(value.content)
    return JSON.stringify(value)
  }
  if (value === undefined || value === null) return ''
  return String(value)
}

function functionToolSpec(tool: JsonObject, name: string): JsonObject {
  const description = asString(tool.description)
  const rawParameters = isObject(tool.parameters) ? tool.parameters : { type: 'object', properties: {} }
  return {
    name,
    ...(description === undefined || description === '' ? {} : { description }),
    parameters: rawParameters,
    ...(tool.strict === true ? { strict: true } : {}),
  }
}

function translateTools(tools: unknown): {
  readonly tools: readonly JsonObject[]
  readonly toolNames: ReadonlyMap<string, ToolNameIdentity>
} {
  const chatTools: JsonObject[] = []
  const toolNames = new Map<string, ToolNameIdentity>()
  if (!Array.isArray(tools)) return { tools: chatTools, toolNames }
  for (const raw of tools) {
    if (!isObject(raw)) continue
    const type = asString(raw.type)
    if (type === 'function' || (type === undefined && typeof raw.name === 'string')) {
      const name = asString(raw.name)
      if (name === undefined || name === '') continue
      chatTools.push({ type: 'function', function: functionToolSpec(raw, name) })
      toolNames.set(name, { name })
      continue
    }
    if (type !== 'namespace' || !Array.isArray(raw.tools)) continue
    const namespace = asString(raw.name)
    if (namespace === undefined || namespace === '') continue
    for (const nestedRaw of raw.tools) {
      if (!isObject(nestedRaw)) continue
      const nestedType = asString(nestedRaw.type)
      if (nestedType !== undefined && nestedType !== 'function') continue
      const name = asString(nestedRaw.name)
      if (name === undefined || name === '') continue
      const identity: ToolNameIdentity = { name, namespace }
      const flat = flatToolName(identity)
      chatTools.push({ type: 'function', function: functionToolSpec(nestedRaw, flat) })
      toolNames.set(flat, identity)
    }
  }
  return { tools: chatTools, toolNames }
}

function translateToolChoice(value: unknown): unknown {
  if (typeof value === 'string') {
    return value === 'auto' || value === 'none' || value === 'required' ? value : undefined
  }
  if (!isObject(value)) return undefined
  if (asString(value.type) !== 'function') return undefined
  const name = asString(value.name)
  if (name === undefined || name === '') return undefined
  const namespace = asString(value.namespace)
  const flat = flatToolName({ name, ...(namespace === undefined ? {} : { namespace }) })
  return { type: 'function', function: { name: flat } }
}

function translateTextFormat(value: unknown): JsonObject | undefined {
  if (!isObject(value) || !isObject(value.format)) return undefined
  const format = value.format
  const type = asString(format.type)
  if (type === 'json_object') return { type: 'json_object' }
  if (type !== 'json_schema') return undefined
  const name = asString(format.name) ?? 'response'
  const schema = isObject(format.schema) ? format.schema : { type: 'object' }
  return {
    type: 'json_schema',
    json_schema: {
      name,
      schema,
      ...(format.strict === true ? { strict: true } : {}),
    },
  }
}

function appendFunctionCall(messages: JsonObject[], item: JsonObject): void {
  const name = asString(item.name)
  if (name === undefined || name === '') return
  const namespace = asString(item.namespace)
  const callId = asString(item.call_id) ?? asString(item.id) ?? `call_${String(messages.length)}`
  const call = {
    id: callId,
    type: 'function',
    function: {
      name: flatToolName({ name, ...(namespace === undefined ? {} : { namespace }) }),
      arguments: asString(item.arguments) ?? '{}',
    },
  }
  const previous = messages[messages.length - 1]
  if (previous !== undefined
    && previous.role === 'assistant'
    && previous.content === null
    && Array.isArray(previous.tool_calls)) {
    previous.tool_calls.push(call)
    return
  }
  messages.push({ role: 'assistant', content: null, tool_calls: [call] })
}

function appendInputItem(messages: JsonObject[], item: unknown): void {
  if (typeof item === 'string') {
    messages.push({ role: 'user', content: item })
    return
  }
  if (!isObject(item)) return
  const type = asString(item.type)
  if (type === 'function_call') {
    appendFunctionCall(messages, item)
    return
  }
  if (type === 'function_call_output') {
    const callId = asString(item.call_id) ?? asString(item.id) ?? `call_${String(messages.length)}`
    messages.push({ role: 'tool', tool_call_id: callId, content: outputTextFromResponses(item.output) })
    return
  }
  // Previous reasoning items are provider-specific and cannot be represented in
  // Chat Completions; tool calls and their outputs carry the required state.
  if (type === 'reasoning') return
  const rawRole = asString(item.role) ?? (type === 'message' ? 'user' : undefined)
  if (rawRole === undefined) return
  if (rawRole !== 'system' && rawRole !== 'developer' && rawRole !== 'user' && rawRole !== 'assistant') return
  const content = chatContentFromResponses(item.content)
  if (content === undefined) return
  // Chat Completions implementations universally accept `system`; newer
  // Responses-style `developer` messages are normalized to it for portability.
  messages.push({ role: rawRole === 'developer' ? 'system' : rawRole, content })
}

/**
 * Translate a Responses API request body into Chat Completions form.
 * Unknown Responses-only fields are deliberately dropped so strict gateways
 * (for example Aliyun DashScope compatible-mode) do not reject the request.
 */
export function translateOpenAiResponsesRequestToChat(input: JsonObject): TranslatedChatRequest {
  const messages: JsonObject[] = []
  const instructions = asString(input.instructions)
  if (instructions !== undefined && instructions.trim() !== '') {
    messages.push({ role: 'system', content: instructions })
  }
  if (typeof input.input === 'string') {
    messages.push({ role: 'user', content: input.input })
  } else if (Array.isArray(input.input)) {
    for (const item of input.input) appendInputItem(messages, item)
  } else if (input.input !== undefined) {
    appendInputItem(messages, input.input)
  }

  mergeAdjacentSystemMessages(messages)

  const { tools, toolNames } = translateTools(input.tools)
  const body: JsonObject = {
    ...(typeof input.model === 'string' ? { model: input.model } : {}),
    messages,
  }
  if (tools.length > 0) body.tools = tools
  const toolChoice = translateToolChoice(input.tool_choice)
  if (toolChoice !== undefined) body.tool_choice = toolChoice
  for (const key of ['temperature', 'top_p', 'presence_penalty', 'frequency_penalty', 'seed', 'user', 'stop', 'parallel_tool_calls'] as const) {
    if (input[key] !== undefined) body[key] = input[key]
  }
  const maxOutputTokens = asNumber(input.max_output_tokens)
  if (maxOutputTokens !== undefined) body.max_tokens = maxOutputTokens
  const stream = input.stream === true
  if (input.stream !== undefined) body.stream = stream
  const responseFormat = translateTextFormat(input.text)
  if (responseFormat !== undefined) body.response_format = responseFormat
  const reasoning = isObject(input.reasoning) ? input.reasoning : undefined
  const reasoningEffort = reasoning === undefined ? undefined : asString(reasoning.effort)
  if (reasoningEffort !== undefined && reasoningEffort !== '' && reasoningEffort !== 'none') {
    body.reasoning_effort = reasoningEffort
  }
  return { body, stream, toolNames }
}

export function mapOpenAiResponsesPathToChat(pathname: string): string {
  return pathname.endsWith('/responses')
    ? `${pathname.slice(0, -'/responses'.length)}/chat/completions`
    : pathname
}
