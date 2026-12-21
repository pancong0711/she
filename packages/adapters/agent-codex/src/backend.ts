/** OpenAI Codex ACP backend implementing the shared SHE ACP runtime contract. */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  AcpSessionBackend,
  type AcpBackendOperation,
  type AcpRuntimeBackendOptions,
  type AcpSpawn,
} from '@she/agent-runtime'
import { CODEX_ACP_PROFILE } from './acp-profile.js'

export type CodexAcpSpawn = AcpSpawn

export interface CodexAcpBackendOptions extends AcpRuntimeBackendOptions {}

function readOptionalFile(path: string): Buffer | string {
  try {
    return readFileSync(path)
  } catch {
    return '<missing>'
  }
}

/** Long-lived Codex ACP backend over the pinned @agentclientprotocol/codex-acp bridge. */
export class CodexAcpBackend extends AcpSessionBackend {
  private readonly codexEnv: NodeJS.ProcessEnv
  private appliedConfigFingerprint: string | undefined

  constructor(options: CodexAcpBackendOptions = {}) {
    super({
      profile: CODEX_ACP_PROFILE,
      options: {
        ...options,
        args: options.args ?? CODEX_ACP_PROFILE.defaultArgs,
      },
    })
    this.codexEnv = options.env ?? process.env
  }

  /**
   * Codex's app-server reads config.toml and model_catalog_json once at
   * process start. SHE rewrites both files whenever a Provider Route's
   * allowedModels changes, so detect the change and restart the bridge before
   * the next model/session/prompt operation. Without this, SHE can display a
   * route model from the current route metadata while Codex still reports its
   * startup catalog, producing
   * `OpenAI Codex (ACP) model is not available: she-proxy/<model>`.
   */
  protected override async beforeOperation(_operation: AcpBackendOperation): Promise<void> {
    const fingerprint = this.configFingerprint()
    if (this.appliedConfigFingerprint === undefined) {
      this.appliedConfigFingerprint = fingerprint
      return
    }
    if (fingerprint === this.appliedConfigFingerprint) return
    if (await this.restartTransportForReload()) {
      this.appliedConfigFingerprint = fingerprint
    }
  }

  private configFingerprint(): string {
    const home = this.codexEnv.HOME?.trim() || homedir()
    const codexHome = this.codexEnv.CODEX_HOME?.trim() || join(home, '.codex')
    const hash = createHash('sha256')
    for (const file of ['config.toml', 'she-model-catalog.json']) {
      hash.update(file)
      hash.update('\0')
      hash.update(readOptionalFile(join(codexHome, file)))
      hash.update('\0')
    }
    return hash.digest('hex')
  }
}
