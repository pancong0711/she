/** Pure hash-route helpers shared by the PWA shell and tests. */

export interface DeepLinkRoute<TTab extends string = string> {
  readonly tab: TTab
  readonly id?: string
}

/** Parse `#/tab[/entity]` while rejecting unknown tabs and unsafe empty IDs. */
export function parseHashRoute<TTab extends string>(hash: string, validTabs: readonly TTab[]): DeepLinkRoute<TTab> | undefined {
  const raw = hash.replace(/^#\/?/, '').trim()
  if (raw === '') return undefined
  const [tabRaw, idRaw] = raw.split('/')
  if (tabRaw === undefined || !validTabs.includes(tabRaw as TTab)) return undefined
  if (idRaw === undefined || idRaw === '') return { tab: tabRaw as TTab }
  let id: string
  try {
    id = decodeURIComponent(idRaw)
  } catch {
    return undefined
  }
  return id === '' ? { tab: tabRaw as TTab } : { tab: tabRaw as TTab, id }
}

export function routeHash<TTab extends string>(tab: TTab, id?: string): string {
  return id === undefined ? `#/${tab}` : `#/${tab}/${encodeURIComponent(id)}`
}
