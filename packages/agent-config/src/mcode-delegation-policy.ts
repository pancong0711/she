/** MiniMax Code (MCode) config.yaml delegation policy merge. */

import { isMap, isScalar, parseDocument } from 'yaml'

/**
 * Merge `agents.default.features.delegation: false` into MCode config.yaml.
 * Preserves other YAML content and is idempotent. Version-locked to the
 * ACP-verified MCode 0.8.8 config shape; re-probe before upgrading MCode.
 */
export function mergeMcodeDelegationDisabledText(source: string): string {
  const doc: any = parseDocument(source.trim() === '' ? '{}\n' : source)
  if (doc.errors.length > 0) throw new Error('MCode config.yaml is not valid YAML')
  let root: any = doc.contents
  if (root === null || root === undefined) {
    doc.contents = doc.createNode({})
    root = doc.contents
  }
  if (!isMap(root)) throw new Error('MCode config.yaml root must be a YAML mapping')
  const existingDelegation = root.getIn(['agents', 'default', 'features', 'delegation'])
  if (existingDelegation === false) return source

  const ensureMapping = (path: readonly string[]): void => {
    for (let index = 0; index < path.length; index += 1) {
      const partial = path.slice(0, index + 1)
      const current = doc.getIn(partial, true)
      if (current === undefined || current === null || (isScalar(current) && current.value === null)) {
        doc.setIn(partial, doc.createNode({}))
      } else if (!isMap(current)) {
        throw new Error(`MCode config.yaml ${partial.join('.')} must be a YAML mapping`)
      }
    }
  }
  ensureMapping(['agents', 'default', 'features'])
  doc.setIn(['agents', 'default', 'features', 'delegation'], false)
  const text = doc.toString()
  if (parseDocument(text).errors.length > 0) throw new Error('generated MCode delegation config failed YAML verification')
  return text
}
