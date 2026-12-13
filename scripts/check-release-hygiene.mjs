#!/usr/bin/env node
/** Fail when tracked release inputs contain high-confidence secrets or local machine paths. */

import { execFileSync } from 'node:child_process'
import { statSync, readFileSync, readdirSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { extname, join, resolve } from 'node:path'

const args = process.argv.slice(2)
const rootArgIndex = args.indexOf('--root')
const root = resolve(rootArgIndex >= 0 ? args[rootArgIndex + 1] ?? process.cwd() : process.cwd())
const scanTracked = args.includes('--tracked')
const explicitPaths = args.filter((item, index) => !item.startsWith('--') && (rootArgIndex < 0 || index !== rootArgIndex + 1))

const TEXT_EXTENSIONS = new Set([
  '', '.md', '.txt', '.json', '.jsonc', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.vue', '.css', '.html',
  '.yml', '.yaml', '.sh', '.ps1', '.cmd', '.bat', '.toml', '.ini', '.env', '.example', '.jsonl',
])
const BINARY_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp', '.woff', '.woff2', '.ttf', '.gz', '.tgz', '.zip', '.wasm'])

const SECRET_PATTERNS = [
  ['GitHub classic token', /\bghp_[A-Za-z0-9]{30,}\b/g],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g],
  ['OpenAI/Anthropic-style key', /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g],
  ['AWS access key id', /\bAKIA[0-9A-Z]{16}\b/g],
  ['Private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ['URL userinfo', /\bhttps?:\/\/[^/\s:@]+:[^/\s@]+@[A-Za-z0-9.:-]+/g],
  ['developer checkout path', /(?:\/home\/|\/Users\/)[A-Za-z0-9._-]+\/(?:Projects|projects|workspace|src)\//g],
  ['Windows user profile path', /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\/g],
]

const ALLOWED_EXACT = new Set([
  'sk-companion-secret',
  'sk-super-secret-value',
  'sk-test-secret',
  'sk-real-provider-secret',
  'sk-e2e-provider-key',
  'sk-e2e-openrouter-key',
  'sk-e2e-opencode-go-key',
  'sk-e2e-dsh-provider-key',
])

function isTextFile(path) {
  const extension = extname(path).toLowerCase()
  if (BINARY_EXTENSIONS.has(extension)) return false
  if (TEXT_EXTENSIONS.has(extension)) return true
  return false
}

function trackedFiles() {
  const output = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  return output.split('\0').filter(Boolean).map(path => join(root, path))
}

function walk(path) {
  let info
  try { info = statSync(path) } catch { return [] }
  if (info.isFile()) return [path]
  if (!info.isDirectory()) return []
  const result = []
  for (const entry of readdirSync(path)) {
    if (entry === 'node_modules' || entry === '.git') continue
    result.push(...walk(join(path, entry)))
  }
  return result
}

function localPathPatterns() {
  const patterns = []
  for (const value of new Set([homedir(), (() => { try { return `/home/${userInfo().username}` } catch { return '' } })()])) {
    if (typeof value !== 'string' || value === '' || value === '/' || value === '/root' || value === '/home/runner') continue
    patterns.push(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  }
  return patterns
}

function lineNumberAt(text, index) {
  return text.slice(0, index).split('\n').length
}

const files = [...new Set([
  ...(scanTracked || explicitPaths.length === 0 ? trackedFiles() : []),
  ...explicitPaths.flatMap(path => walk(resolve(root, path))),
])]
const findings = []
const localPaths = localPathPatterns()
for (const file of files) {
  if (!isTextFile(file)) continue
  let text
  try { text = readFileSync(file, 'utf8') } catch { continue }
  for (const [kind, pattern] of SECRET_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) {
      const value = match[0]
      if (kind === 'OpenAI/Anthropic-style key' && (ALLOWED_EXACT.has(value) || value.startsWith('sk-e2e-'))) continue
      if (kind === 'URL userinfo' && value.endsWith('@example.com')) continue
      if (kind === 'developer checkout path' && value.startsWith('/home/user/')) continue
      findings.push({ kind, file, line: lineNumberAt(text, match.index ?? 0), preview: value.slice(0, 12) + '…' })
    }
  }
  for (const pattern of localPaths) {
    const regex = new RegExp(pattern, 'g')
    for (const match of text.matchAll(regex)) {
      findings.push({ kind: 'developer local path', file, line: lineNumberAt(text, match.index ?? 0), preview: match[0] })
    }
  }
}

if (findings.length > 0) {
  for (const finding of findings) {
    process.stderr.write(`${finding.file}:${String(finding.line)}: ${finding.kind}: ${finding.preview}\n`)
  }
  process.exitCode = 1
} else {
  process.stdout.write(`release hygiene ok: ${String(files.length)} files scanned\n`)
}
