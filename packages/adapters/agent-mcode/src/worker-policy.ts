/** MCode official config.yaml helper for worker no-subagent policy. */

import { join } from 'node:path'
import { readConfigText, writeConfigText } from '@she/agent-config/config-io'
import { mergeMcodeDelegationDisabledText } from '@she/agent-config/mcode-delegation-policy'

export { mergeMcodeDelegationDisabledText }

export interface McodeWorkerPolicyResult {
  readonly path: string
  readonly status: 'applied' | 'unchanged' | 'skipped'
}

/** Resolve the active MCode data directory (same `MINIMAX_DATA_DIR` contract as `mcode`). */
export function resolveMcodeDataDir(env: NodeJS.ProcessEnv = process.env, fallbackHome = '/home/agent'): string {
  const configured = env.MINIMAX_DATA_DIR?.trim()
  if (configured !== undefined && configured !== '') return configured
  const home = env.HOME?.trim() || fallbackHome
  return join(home, '.minimax')
}

export async function ensureMcodeNoSubagentConfig(input: {
  readonly dataDir?: string
  readonly env?: NodeJS.ProcessEnv
  readonly fallbackHome?: string
} = {}): Promise<McodeWorkerPolicyResult> {
  const dataDir = input.dataDir?.trim()
    || resolveMcodeDataDir(input.env ?? process.env, input.fallbackHome ?? '/home/agent')
  const path = join(dataDir, 'config.yaml')
  const currentFile = await readConfigText(path)
  const current = currentFile.text ?? ''
  const next = mergeMcodeDelegationDisabledText(current)
  if (currentFile.exists && current === next) return { path, status: 'unchanged' }
  await writeConfigText(path, next)
  return { path, status: 'applied' }
}

/** Apply `SHE_MCODE_WORKER_POLICY=no-subagent` when configured. */
export async function applyMcodeWorkerPolicy(env: NodeJS.ProcessEnv = process.env): Promise<McodeWorkerPolicyResult | undefined> {
  const policy = env.SHE_MCODE_WORKER_POLICY?.trim().toLowerCase()
  if (policy === undefined || policy === '' || policy === 'standard') return undefined
  if (policy !== 'no-subagent') {
    throw new Error(`SHE_MCODE_WORKER_POLICY must be "standard" or "no-subagent" (received: ${policy})`)
  }
  return await ensureMcodeNoSubagentConfig({ env })
}
