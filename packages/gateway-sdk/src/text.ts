/** Capability fallback helpers for connectors that cannot render Markdown. */

function stripInlineMarkdown(value: string): string {
  return value
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt: string, url: string) => alt.trim() === '' ? url : `${alt} (${url})`)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label: string, url: string) => `${label} (${url})`)
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,!?:;])/g, '$1$2')
    .replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,!?:;])/g, '$1$2')
    .replace(/<([a-z][^>]*)>/gi, '')
    .replace(/\\([\\`*_[\]{}()#+\-.!>])/g, '$1')
}

/**
 * Best-effort Markdown-to-plain-text projection for channels that only support
 * plain text. It preserves code block contents verbatim and keeps list layout.
 */
export function markdownToPlainText(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const output: string[] = []
  let fence: string | undefined

  for (const line of lines) {
    const fenceMatch = /^\s*(```+|~~~+)/.exec(line)
    if (fenceMatch !== null) {
      if (fence === undefined) {
        fence = fenceMatch[1] ?? '```'
      } else if (fenceMatch[1]?.startsWith(fence[0] ?? '`') === true) {
        fence = undefined
      } else {
        output.push(line)
      }
      continue
    }
    if (fence !== undefined) {
      output.push(line)
      continue
    }

    let next = line.replace(/^(?:\s*>\s?)+/, '')
    next = next.replace(/^\s{0,3}#{1,6}\s+/, '')
    if (/^\s*([-*_])\1{2,}\s*$/.test(next)) {
      next = '---'
    } else {
      const unordered = /^(\s*)[-*+]\s+(.*)$/.exec(next)
      if (unordered !== null) {
        next = `${unordered[1] ?? ''}- ${unordered[2] ?? ''}`
      }
      next = stripInlineMarkdown(next)
    }
    output.push(next.replace(/\s+$/u, ''))
  }

  return output.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

function splitLongLine(line: string, maxChars: number): readonly string[] {
  if (line.length <= maxChars) return [line]
  const chars = Array.from(line)
  const chunks: string[] = []
  for (let index = 0; index < chars.length; index += maxChars) {
    chunks.push(chars.slice(index, index + maxChars).join(''))
  }
  return chunks
}

/**
 * Splits text into connector-sized chunks. It prefers paragraph boundaries,
 * then line boundaries, and finally hard character boundaries for oversized
 * lines. Every returned chunk is non-empty and at most `maxChars` characters.
 */
export function chunkTextForChannel(text: string, maxChars: number): readonly string[] {
  if (!Number.isInteger(maxChars) || maxChars < 1) {
    throw new Error('maxChars must be a positive integer')
  }
  const normalized = text.replace(/\r\n?/g, '\n').trim()
  if (normalized === '') return []

  const paragraphs = normalized.split(/\n{2,}/)
  const chunks: string[] = []
  let current = ''
  const flush = (): void => {
    if (current !== '') {
      chunks.push(current)
      current = ''
    }
  }
  const append = (piece: string): void => {
    if (current === '') {
      current = piece
      return
    }
    if (current.length + 2 + piece.length <= maxChars) {
      current = `${current}\n\n${piece}`
      return
    }
    flush()
    current = piece
  }

  for (const paragraph of paragraphs) {
    const normalizedParagraph = paragraph.trim()
    if (normalizedParagraph === '') continue
    if (normalizedParagraph.length <= maxChars) {
      append(normalizedParagraph)
      continue
    }
    const lines = normalizedParagraph.split('\n')
    let lineBlock = ''
    const flushLineBlock = (): void => {
      if (lineBlock !== '') {
        append(lineBlock)
        lineBlock = ''
      }
    }
    for (const line of lines) {
      const candidate = lineBlock === '' ? line : `${lineBlock}\n${line}`
      if (candidate.length <= maxChars) {
        lineBlock = candidate
        continue
      }
      flushLineBlock()
      for (const part of splitLongLine(line, maxChars)) {
        append(part)
      }
    }
    flushLineBlock()
  }
  flush()
  return chunks
}
