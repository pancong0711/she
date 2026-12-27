/**
 * Narrow OpenAI Chat Completions compatibility normalization performed before
 * forwarding to strict OpenAI-compatible gateways.
 */

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAliyunOpenAiCompatHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return /(?:^|\.)dashscope(?:-intl|-us)?\.aliyuncs\.com$/u.test(host)
    || /(?:^|\.)maas\.aliyuncs\.com$/u.test(host)
    || /(?:^|\.)maas\.(?:qianwenaiapi|qwencloudapi)\.com$/u.test(host)
}

function isAliyunOpenAiCompatUpstream(upstreamBaseUrl: string, provider: string): boolean {
  try {
    if (isAliyunOpenAiCompatHost(new URL(upstreamBaseUrl).hostname)) return true
  } catch {
    // Fall through to the provider-name hint for legacy/test endpoints.
  }
  const normalized = provider.trim().toLowerCase()
  return normalized === 'aliyun'
    || normalized === 'dashscope'
    || normalized === 'qianwen'
    || normalized === 'qianwenai'
    || normalized === 'qianwenaiapi'
    || normalized === 'qwencloud'
    || normalized === 'qwencloudapi'
}

function textBlocksToString(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  const parts: string[] = []
  for (const item of value) {
    if (!isJsonObject(item) || item.type !== 'text' || typeof item.text !== 'string') return undefined
    // Preserve content blocks carrying gateway-specific metadata (for example
    // cache_control); only plain text blocks are safe to collapse.
    if (Object.keys(item).some(key => key !== 'type' && key !== 'text')) return undefined
    parts.push(item.text)
  }
  return parts.join('\n')
}

/**
 * Normalize only the narrow OpenAI Chat Completions compatibility cases that
 * SHE-managed harnesses are known to emit but strict gateways reject:
 *
 * - text-only content arrays (`[{ type: "text", text: "..." }]`) become strings;
 * - null/omitted message content becomes an empty string;
 * - for Aliyun/DashScope-family endpoints, remove/translate fields their
 *   compatible-mode schema does not accept (`store`, `max_completion_tokens`,
 *   `reasoning_effort`, `developer` role and tool-level `strict`).
 *
 * Non-JSON bodies, non-chat paths and unknown shapes are forwarded unchanged.
 */
export function normalizeOpenAiChatRequestBody(
  body: Buffer,
  context: { readonly upstreamBaseUrl: string; readonly requestPath: string; readonly provider: string },
): Buffer {
  const pathname = context.requestPath.split('?')[0] ?? ''
  if (body.byteLength === 0 || !pathname.endsWith('/chat/completions')) return body
  let parsed: unknown
  try {
    parsed = JSON.parse(body.toString('utf8'))
  } catch {
    return body
  }
  if (!isJsonObject(parsed)) return body
  let changed = false
  const strictAliyun = isAliyunOpenAiCompatUpstream(context.upstreamBaseUrl, context.provider)

  if (Array.isArray(parsed.messages)) {
    for (const message of parsed.messages) {
      if (!isJsonObject(message)) continue
      if (strictAliyun && message.role === 'developer') {
        message.role = 'system'
        changed = true
      }
      const collapsed = textBlocksToString(message.content)
      if (collapsed !== undefined) {
        message.content = collapsed
        changed = true
      } else if (Array.isArray(message.content) && message.content.length === 0) {
        message.content = ''
        changed = true
      } else if (message.content === null || message.content === undefined) {
        // Pure-text OpenAI-compatible gateways require a string content field.
        message.content = ''
        changed = true
      }
    }
  }

  if (strictAliyun) {
    if ('store' in parsed) {
      delete parsed.store
      changed = true
    }
    if ('max_completion_tokens' in parsed) {
      if (parsed.max_tokens === undefined) parsed.max_tokens = parsed.max_completion_tokens
      delete parsed.max_completion_tokens
      changed = true
    }
    if ('reasoning_effort' in parsed) {
      delete parsed.reasoning_effort
      changed = true
    }
    if (Array.isArray(parsed.tools)) {
      for (const tool of parsed.tools) {
        if (!isJsonObject(tool) || !isJsonObject(tool.function)) continue
        if ('strict' in tool.function) {
          delete tool.function.strict
          changed = true
        }
      }
    }
  }

  return changed ? Buffer.from(JSON.stringify(parsed), 'utf8') : body
}
