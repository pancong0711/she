/** Control-plane administrative store diagnostics and backup API domain. */

import type {
  ModelProxyCapabilityView,
  ModelProxyStatusView,
  StoreBackupResultView,
  StoreIntegrityReportView,
  StoreTransactionStatsView,
} from '@she/protocol'
import { getResult, mutateResult } from './http.js'

export type {
  ModelProxyCapabilityView,
  ModelProxyStatusView,
  StoreBackupResultView,
  StoreIntegrityReportView,
  StoreTransactionStatsView,
} from '@she/protocol'

export async function loadStoreIntegrity(signal?: AbortSignal): Promise<StoreIntegrityReportView> {
  return await getResult<StoreIntegrityReportView>('/v1/admin/store-integrity', signal)
}

export async function loadStoreStats(signal?: AbortSignal): Promise<StoreTransactionStatsView> {
  return await getResult<StoreTransactionStatsView>('/v1/admin/store-stats', signal)
}

export async function backupStore(): Promise<StoreBackupResultView> {
  return await mutateResult<StoreBackupResultView>('POST', '/v1/admin/store-backup', {})
}

export async function loadModelProxyStatus(signal?: AbortSignal): Promise<ModelProxyStatusView> {
  return await getResult<ModelProxyStatusView>('/v1/admin/model-proxy/status', signal)
}

export async function loadModelProxyCapabilities(signal?: AbortSignal): Promise<readonly ModelProxyCapabilityView[]> {
  return await getResult<readonly ModelProxyCapabilityView[]>('/v1/admin/model-proxy/capabilities', signal)
}
