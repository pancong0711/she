import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseDocument } from 'yaml'
import { dshAcpArgs } from '../src/index.js'

const overlayPath = fileURLToPath(new URL('../dsh-profile/acp-minimal.cordis.patch.yml', import.meta.url))
const overlayText = readFileSync(overlayPath, 'utf8')
const outboxOverlayPath = fileURLToPath(new URL('../dsh-profile/acp-outbox.cordis.patch.yml', import.meta.url))
const outboxOverlayText = readFileSync(outboxOverlayPath, 'utf8')

/**
 * The overlay must stay a valid dsh patch list and keep its contract with the
 * sidecar launcher (SHE design doc docs/20261216-设计-acp-minimal-profile.md):
 * retired host-plane rows, the persistent-shell + compaction inserts, and no
 * `!!js` generation gates on disable targets.
 */
describe('acp-minimal dsh overlay', () => {
  const document = parseDocument(overlayText)
  const entries = document.contents.toJSON() as Record<string, unknown>[]

  it('parses as an ordered patch list without errors', () => {
    expect(document.errors).toEqual([])
    expect(Array.isArray(entries)).toBe(true)
  })

  it('retires every unwanted host-plane model-face row', () => {
    const disabled = new Set(entries
      .filter(entry => entry.disabled === true && entry.insert === undefined)
      .map(entry => String(entry.id)))
    for (const id of [
      'tool-bash', 'tool-pwsh', 'tool-jobs', 'tool-fs', 'tool-fs-search',
      'skill-filesystem', 'tool-skill', 'command-goal', 'tool-goal', 'plan-mode',
      'tool-subagent-control', 'tool-subagent', 'tool-subagent-fork',
      'workflow-ptc', 'tool-workflow', 'tool-agent-team', 'agent-instructions',
      'tool-todo', 'tool-web', 'tool-plugin-manager',
    ]) {
      expect(disabled.has(id), `expected ${id} disabled`).toBe(true)
    }
  })

  it('leaves host-plane automatic compaction active and does not insert a duplicate', () => {
    // ACP has no slash-command surface; unlike feishu4dsh's channel minimal,
    // acp-minimal relies on the host-plane compaction-basic row already mounted
    // by dsh-base. Inserting a second instance would double-compact a session.
    const disabled = entries
      .filter(entry => entry.disabled === true && entry.insert === undefined)
      .map(entry => String(entry.id))
    expect(disabled).not.toContain('compaction-basic')
    expect(disabled).not.toContain('command-compact')
    const inserts = entries.filter(entry => Array.isArray(entry.insert)).flatMap(entry => entry.insert as Record<string, unknown>[])
    expect(inserts.some(entry => entry.name === '@deepseek-ai/dsh-compaction-basic')).toBe(false)
  })

  it('inserts the terminal service, persistent shell backends and SHE persona', () => {
    const inserts = entries.filter(entry => Array.isArray(entry.insert)).flatMap(entry => entry.insert as Record<string, unknown>[])
    const names = inserts.map(entry => String(entry.name))
    // The persistent bash tool injects the terminal service, which dsh-base
    // does not mount on its own (the web/sdk presets mount it in-group).
    expect(names).toContain('@deepseek-ai/dsh-terminal')
    expect(names).toContain('@deepseek-ai/dsh-terminal-bash')
    expect(names).toContain('@deepseek-ai/dsh-tool-bash-persistent')
    expect(names).toContain('@deepseek-ai/dsh-tool-pwsh-persistent')
    const systemPrompt = entries.find(entry => entry.id === 'system-prompt') as Record<string, any>
    expect(String(systemPrompt.config.personaPrefix)).toContain('{{model}}')
    expect(String(systemPrompt.config.personaPrefix)).toContain('she_team')
  })

  it('avoids !!js gates on plain disable overrides (patch targeting is static)', () => {
    for (const entry of entries) {
      if (entry.insert !== undefined || entry.disabled === undefined) continue
      expect(typeof entry.disabled, `disable for ${String(entry.id)} must be a literal boolean`).toBe('boolean')
    }
  })
})

describe('acp-outbox dsh overlay', () => {
  const document = parseDocument(outboxOverlayText)
  const entries = document.contents.toJSON() as Record<string, unknown>[]

  it('grants /outbox and /shared as additional workspace-write roots while preserving defaults', () => {
    expect(document.errors).toEqual([])
    const policy = entries.find(entry => entry.id === 'sandbox-policy') as Record<string, any>
    expect(policy).toBeDefined()
    expect(policy.config.additionalWritableRoots).toEqual(['/outbox', '/shared'])
    expect(policy.config.mode).toContain('workspace-write')
    expect(policy.config.workspaceRoot).toContain('process.cwd()')
  })
})

describe('dshAcpArgs', () => {
  it('defaults to the shipped acp profile', () => {
    expect(dshAcpArgs(undefined, undefined)).toEqual(['--profile', 'acp'])
    expect(dshAcpArgs('  ', [])).toEqual(['--profile', 'acp'])
  })

  it('emits repeatable --patch overlays in order, skipping blanks', () => {
    expect(dshAcpArgs('acp-minimal', ['/a.yml', '', '  ', '/b.yml'])).toEqual([
      '--profile', 'acp-minimal', '--patch', '/a.yml', '--patch', '/b.yml',
    ])
  })
})
