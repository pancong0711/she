/** dsh ACP backend implementing the shared SHE ACP session runtime contract. */

import {
  AcpSessionBackend,
  type AcpHarnessProfile,
  type AcpRuntimeBackendOptions,
  type AcpSpawn,
} from '@she/agent-runtime'

export type DshAcpSpawn = AcpSpawn

export interface DshAcpBackendOptions extends AcpRuntimeBackendOptions {
  /** dsh profile selected for the long-lived ACP process (default `acp`). */
  readonly profile?: string
  /** Extra `--patch` overlay files applied after the profile layers. */
  readonly patchPaths?: readonly string[]
}

const DSH_ACP_PROFILE: AcpHarnessProfile = {
  adapterId: 'dsh',
  displayName: 'dsh (ACP)',
  defaultBinary: 'dsh',
  defaultArgs: ['--profile', 'acp'],
  stopReasonLabel: 'dsh',
  defaults: {
    controlTimeoutMs: 30_000,
    promptTimeoutMs: 30 * 60_000,
    closeTimeoutMs: 5_000,
    maxConcurrentPrompts: 1,
  },
  session: {
    resumeMethod: 'session/resume',
    closeOnDispose: true,
    closeCatalogSession: true,
    // DshAcpModeBackend validates and routes the official dsh ACP compositions.
    officialPresets: ['standard', 'minimal'],
  },
}

/** Build the dsh launcher argv for a profile plus optional patch overlays. */
export function dshAcpArgs(
  profile: string | undefined,
  patchPaths: readonly string[] | undefined,
): readonly string[] {
  const trimmed = profile?.trim() ?? ''
  const name = trimmed !== '' ? trimmed : 'acp'
  const patches = (patchPaths ?? []).map(item => item.trim()).filter(item => item !== '')
  return ['--profile', name, ...patches.flatMap(patch => ['--patch', patch])]
}

/** Long-lived dsh ACP profile backend over JSON-RPC/NDJSON stdio. */
export class DshAcpBackend extends AcpSessionBackend {
  constructor(options: DshAcpBackendOptions = {}) {
    super({
      profile: DSH_ACP_PROFILE,
      options: {
        ...options,
        args: options.args ?? dshAcpArgs(options.profile, options.patchPaths),
      },
    })
  }
}
