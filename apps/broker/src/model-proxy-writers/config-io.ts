/** Safe config readers/writers shared by model-proxy agent writers. */

import { readConfigText, writeConfigText } from '@she/agent-config/config-io'
import { isRecord, type JsonRecord } from './types.js'

export { readConfigText, writeConfigText }

export async function readJsonConfig(path: string): Promise<{ readonly exists: boolean; readonly value?: JsonRecord }> {
  const current = await readConfigText(path)
  if (!current.exists) return { exists: false }
  const parsed = JSON.parse(current.text ?? '') as unknown
  if (!isRecord(parsed)) throw new Error('agent config root must be a JSON object')
  return { exists: true, value: parsed }
}

export async function writeJsonConfig(path: string, value: JsonRecord): Promise<void> {
  await writeConfigText(path, `${JSON.stringify(value, null, 2)}\n`)
}
