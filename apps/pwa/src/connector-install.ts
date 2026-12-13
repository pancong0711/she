/** Pure helpers for connector install/update status in the PWA. */

export interface ConnectorBinaryVersionState {
  readonly installed?: boolean
  readonly feishuVersion?: string | null
  readonly dingtalkVersion?: string | null
  /** Actual resolved @she/client version used by the connector process. */
  readonly sheClientVersion?: string | null
  /** SHE-verified @she/client version required by the connector. */
  readonly sheClientTargetVersion?: string | null
  /** Actual resolved @she/protocol version used by the connector process. */
  readonly sheProtocolVersion?: string | null
  /** SHE-verified @she/protocol version required by the connector. */
  readonly sheProtocolTargetVersion?: string | null
}

function parseVersion(value: string): number[] {
  return String(value).replace(/^v/, '').split(/[.+-]/).map(part => Number.parseInt(part, 10) || 0)
}

export function connectorVersionIsOlder(current: string | null | undefined, target: string | null | undefined): boolean {
  if (target === null || target === undefined || target === '') return false
  if (current === null || current === undefined || current === '') return true
  const left = parseVersion(current)
  const right = parseVersion(target)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] ?? 0
    const b = right[index] ?? 0
    if (a !== b) return a < b
  }
  return false
}

export function connectorInstallNeedsUpdate(
  state: ConnectorBinaryVersionState,
  targetVersion: string | null | undefined,
): boolean {
  if (state.installed !== true) return true
  const feishu = state.feishuVersion ?? undefined
  const dingtalk = state.dingtalkVersion ?? undefined
  if (feishu === undefined || dingtalk === undefined) return true
  if (feishu !== dingtalk) return true
  const client = state.sheClientVersion ?? undefined
  const clientTarget = state.sheClientTargetVersion ?? undefined
  if (clientTarget !== undefined && clientTarget !== '' && client !== clientTarget) return true
  const protocol = state.sheProtocolVersion ?? undefined
  const protocolTarget = state.sheProtocolTargetVersion ?? undefined
  if (protocolTarget !== undefined && protocolTarget !== '' && protocol !== protocolTarget) return true
  return connectorVersionIsOlder(feishu, targetVersion)
}

export function connectorInstallStatusLabel(input: {
  readonly state: ConnectorBinaryVersionState
  readonly targetVersion?: string | null
  readonly upstreamVersion?: string | null
  readonly upstreamStatus?: 'up_to_date' | 'newer_verified' | 'newer_unverified' | 'unavailable' | null
}): string {
  const target = input.targetVersion ?? input.upstreamVersion ?? undefined
  if (connectorInstallNeedsUpdate(input.state, target)) {
    if (input.state.installed !== true) return target === undefined ? '未安装' : `未安装；将安装 ${target}`
    if (input.state.sheClientTargetVersion !== undefined
      && input.state.sheClientTargetVersion !== ''
      && input.state.sheClientVersion !== input.state.sheClientTargetVersion) {
      return `@she/client ${input.state.sheClientVersion ?? 'unknown'} / 目标 ${input.state.sheClientTargetVersion}，需要重新安装`
    }
    if (input.state.sheProtocolTargetVersion !== undefined
      && input.state.sheProtocolTargetVersion !== ''
      && input.state.sheProtocolVersion !== input.state.sheProtocolTargetVersion) {
      return `@she/protocol ${input.state.sheProtocolVersion ?? 'unknown'} / 目标 ${input.state.sheProtocolTargetVersion}，需要重新安装`
    }
    return target === undefined ? '需要更新' : `有新版本可更新到 ${target}`
  }
  if (input.upstreamStatus === 'newer_unverified' && input.upstreamVersion !== null && input.upstreamVersion !== undefined) {
    return `已是最新已验证版本；上游 ${input.upstreamVersion} 尚未验证`
  }
  return '已是最新已验证版本'
}
