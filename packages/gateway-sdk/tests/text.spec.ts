import { describe, expect, it } from 'vitest'
import { chunkTextForChannel, markdownToPlainText } from '../src/text.js'

describe('markdownToPlainText', () => {
  it('converts headings, emphasis, links and list markers for plain-text channels', () => {
    const markdown = [
      '# Result',
      '',
      '**Done**: see [the report](https://example.com/report).',
      '',
      '- first item',
      '* second item',
      '',
      '> quoted text',
    ].join('\n')
    expect(markdownToPlainText(markdown)).toBe([
      'Result',
      '',
      'Done: see the report (https://example.com/report).',
      '',
      '- first item',
      '- second item',
      '',
      'quoted text',
    ].join('\n'))
  })

  it('preserves fenced code block contents without applying inline formatting', () => {
    const markdown = [
      'Before',
      '```ts',
      'const value = `**not bold**`',
      '```',
      'After [link](https://example.com)',
    ].join('\n')
    expect(markdownToPlainText(markdown)).toBe([
      'Before',
      'const value = `**not bold**`',
      'After link (https://example.com)',
    ].join('\n'))
  })

  it('handles images and inline code', () => {
    expect(markdownToPlainText('![diagram](https://example.com/a.png) and `code`')).toBe(
      'diagram (https://example.com/a.png) and code',
    )
  })
})

describe('chunkTextForChannel', () => {
  it('prefers paragraph boundaries and keeps every chunk within the limit', () => {
    const text = ['first paragraph', '', 'second paragraph', '', 'third paragraph'].join('\n')
    const chunks = chunkTextForChannel(text, 20)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.every(chunk => chunk.length <= 20)).toBe(true)
    expect(chunks.join('\n\n')).toBe(text)
  })

  it('splits oversized lines and handles unicode without breaking surrogate pairs', () => {
    const chunks = chunkTextForChannel('😀😀😀😀😀😀', 3)
    expect(chunks).toEqual(['😀😀😀', '😀😀😀'])
  })

  it('rejects invalid limits and returns no chunk for empty text', () => {
    expect(() => chunkTextForChannel('text', 0)).toThrow('maxChars')
    expect(chunkTextForChannel('   ', 10)).toEqual([])
  })
})
