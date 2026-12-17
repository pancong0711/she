/** Kimi Code official config helper for worker no-subagent policy. */

import { join } from 'node:path'
import { readConfigText, writeConfigText } from '@she/agent-config/config-io'
import { KIMI_NO_SUBAGENT_TOOLS, mergeKimiToolsDisabledText } from '@she/agent-config/kimi-tools-policy'

export { KIMI_NO_SUBAGENT_TOOLS, mergeKimiToolsDisabledText }

export interface KimiWorkerPolicyResult {
  readonly path: string
  readonly status: 'applied' | 'unchanged' | 'skipped'
}

export function resolveKimiCodeHome(env: NodeJS.ProcessEnv = process.env, fallbackHome = '/home/agent'): string {
  const configured = env.KIMI_CODE_HOME?.trim()
  if (configured !== undefined && configured !== '') return configured
  const home = env.HOME?.trim() || fallbackHome
  return join(home, '.kimi-code')
}

export async function ensureKimiNoSubagentConfig(input: {
  readonly kimiHome?: string
  readonly env?: NodeJS.ProcessEnv
  readonly fallbackHome?: string
  readonly disabledTools?: readonly string[]
} = {}): Promise<KimiWorkerPolicyResult> {
  const kimiHome = input.kimiHome?.trim()
    || resolveKimiCodeHome(input.env ?? process.env, input.fallbackHome ?? '/home/agent')
  const path = join(kimiHome, 'config.toml')
  const currentFile = await readConfigText(path)
  const current = currentFile.text ?? ''
  const tools = input.disabledTools ?? KIMI_NO_SUBAGENT_TOOLS
  const next = mergeKimiToolsDisabledText(current, tools)
  if (currentFile.exists && current === next) return { path, status: 'unchanged' }
  await writeConfigText(path, next)
  return { path, status: 'applied' }
}

/** Apply `SHE_KIMI_WORKER_POLICY=no-subagent` when configured. */
export async function applyKimiWorkerPolicy(env: NodeJS.ProcessEnv = process.env): Promise<KimiWorkerPolicyResult | undefined> {
  const policy = env.SHE_KIMI_WORKER_POLICY?.trim().toLowerCase()
  if (policy === undefined || policy === '' || policy === 'standard') return undefined
  if (policy !== 'no-subagent') {
    throw new Error(`SHE_KIMI_WORKER_POLICY must be "standard" or "no-subagent" (received: ${policy})`)
  }
  return await ensureKimiNoSubagentConfig({ env })
}
