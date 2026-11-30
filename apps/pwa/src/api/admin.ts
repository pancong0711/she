/** Control-plane administrative store diagnostics and backup API domain. */

import type {
  StoreBackupResultView,
  StoreIntegrityReportView,
  StoreTransactionStatsView,
} from '@she/protocol'
import { getResult, mutateResult } from './http.js'

export type { StoreBackupResultView, StoreIntegrityReportView, StoreTransactionStatsView } from '@she/protocol'

export async function loadStoreIntegrity(signal?: AbortSignal): Promise<StoreIntegrityReportView> {
  return await getResult<StoreIntegrityReportView>('/v1/admin/store-integrity', signal)
}

export async function loadStoreStats(signal?: AbortSignal): Promise<StoreTransactionStatsView> {
  return await getResult<StoreTransactionStatsView>('/v1/admin/store-stats', signal)
}

export async function backupStore(): Promise<StoreBackupResultView> {
  return await mutateResult<StoreBackupResultView>('POST', '/v1/admin/store-backup', {})
}
