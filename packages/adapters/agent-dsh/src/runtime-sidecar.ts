/** dsh ACP runtime sidecar through the shared SHE runtime WebService protocol. */

import { AcpRuntimeSidecar } from '@she/agent-runtime'
import { DshAcpBackend, type DshAcpBackendOptions } from './backend.js'
import { DshAcpModeBackend, dshMinimalSessionStatePath, type DshAcpMode, type DshTeamToolBackend } from './mode-backend.js'

export interface DshRuntimeSidecarOptions extends DshAcpBackendOptions {
  readonly sidecarBearerToken?: string
  readonly maxBodyBytes?: number
  readonly toolRequestTimeoutMs?: number
  readonly enableTeamTools?: boolean
  readonly defaultMode?: DshAcpMode
  readonly minimalPatchPaths?: readonly string[]
}

export class DshRuntimeSidecar {
  readonly backend: DshTeamToolBackend
  private readonly host: AcpRuntimeSidecar<DshTeamToolBackend>

  constructor(options: DshRuntimeSidecarOptions) {
    const {
      sidecarBearerToken: _sidecarBearerToken,
      maxBodyBytes: _maxBodyBytes,
      toolRequestTimeoutMs: _toolRequestTimeoutMs,
      enableTeamTools: _enableTeamTools,
      defaultMode: _defaultMode,
      minimalPatchPaths: _minimalPatchPaths,
      ...backendConfig
    } = options
    const backendOptions: DshAcpBackendOptions = {
      ...backendConfig,
      enableTeamTools: options.enableTeamTools !== false,
    }
    const minimalPatchPaths = (options.minimalPatchPaths ?? [])
      .map(item => item.trim())
      .filter(item => item !== '')
    if (minimalPatchPaths.length === 0) {
      this.backend = new DshAcpBackend(backendOptions)
    } else {
      const standard = new DshAcpBackend({
        ...backendOptions,
        patchPaths: backendOptions.patchPaths ?? [],
      })
      const minimalStatePath = dshMinimalSessionStatePath(backendOptions.sessionStatePath)
      const minimal = new DshAcpBackend({
        ...backendOptions,
        patchPaths: [...(backendOptions.patchPaths ?? []), ...minimalPatchPaths],
        ...(minimalStatePath === undefined ? {} : { sessionStatePath: minimalStatePath }),
      })
      this.backend = new DshAcpModeBackend({
        standard,
        minimal,
        ...(options.defaultMode === undefined ? {} : { defaultMode: options.defaultMode }),
      })
    }
    this.host = new AcpRuntimeSidecar({
      backend: this.backend,
      ...(options.sidecarBearerToken === undefined ? {} : { sidecarBearerToken: options.sidecarBearerToken }),
      ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
      ...(options.toolRequestTimeoutMs === undefined ? {} : { toolRequestTimeoutMs: options.toolRequestTimeoutMs }),
      enableTeamTools: options.enableTeamTools !== false,
      teamMcpLabel: 'dsh',
    })
  }

  async start(host = '127.0.0.1', port = 0): Promise<{ readonly host: string; readonly port: number; readonly endpoint: string }> {
    return await this.host.start(host, port)
  }

  async close(): Promise<void> {
    await this.host.close()
  }
}
