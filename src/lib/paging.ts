/**
 * Collects every page of a cursor-paged service list.
 *
 * `/api/session` returns only the newest 50 sessions unless asked for more,
 * and always includes a `next` cursor — even on its last page — so paging
 * stops on a short or empty page rather than on a missing cursor.
 */
export interface Page<T> {
  readonly data?: readonly T[]
  readonly cursor?: { readonly next?: string | null }
}

export async function collectPages<T>(
  fetchPage: (cursor: string | undefined) => Promise<Page<T>>,
  pageSize: number,
  maxPages = 50,
): Promise<T[]> {
  const all: T[] = []
  let cursor: string | undefined
  for (let page = 0; page < maxPages; page++) {
    const body = await fetchPage(cursor)
    const data = body.data ?? []
    all.push(...data)
    const next = body.cursor?.next
    if (data.length < pageSize || !next) break
    cursor = next
  }
  return all
}
