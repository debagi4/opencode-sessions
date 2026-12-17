/**
 * A session's full message history, for the TUI.
 *
 * The TUI's own message cache holds a recent window of each session, not its
 * whole history, so threads derived from it alone lose their beginnings once a
 * session grows — the first message of a conversation silently disappears. The
 * messages view therefore pages the full history from the service once, then
 * merges the live cache over it so new messages still appear as they arrive.
 */

/** One page from `client.session.message.list`: `{ data, cursor }`, or a bare array. */
type Page =
  | { readonly data?: readonly unknown[]; readonly cursor?: { readonly next?: string | null } }
  | readonly unknown[]

export type ListPage = (input: {
  sessionID: string
  limit?: number
  order?: "asc" | "desc"
  cursor?: string
}) => Promise<Page | undefined>

const PAGE = 200

/**
 * Every message in a session, oldest first, up to `max`.
 *
 * The first request sets the order; later ones follow `cursor.next` alone,
 * because the service rejects a cursor combined with an order.
 */
export async function fetchHistory(list: ListPage, sessionID: string, max = 5_000): Promise<unknown[]> {
  const messages: unknown[] = []
  let cursor: string | undefined
  do {
    const page = await list(
      cursor ? { sessionID, limit: PAGE, cursor } : { sessionID, limit: PAGE, order: "asc" },
    )
    const data = Array.isArray(page) ? page : ((page as { data?: unknown[] } | undefined)?.data ?? [])
    messages.push(...data)
    const next = Array.isArray(page)
      ? undefined
      : (page as { cursor?: { next?: string | null } } | undefined)?.cursor?.next
    cursor = data.length > 0 && next ? next : undefined
  } while (cursor && messages.length < max)
  return messages
}

const idOf = (message: unknown) => (message as { id?: unknown } | null)?.id

/**
 * Fetched history with the live cache laid over it: one entry per message id,
 * the live copy winning (it may have finished streaming since the fetch), and
 * live-only messages appended. Messages without an id are kept as-is.
 */
export function merge(fetched: readonly unknown[], live: readonly unknown[]): unknown[] {
  const fresh = new Map<unknown, unknown>()
  for (const message of live) {
    const id = idOf(message)
    if (id !== undefined) fresh.set(id, message)
  }
  const seen = new Set<unknown>()
  const merged = fetched.map((message) => {
    const id = idOf(message)
    if (id === undefined) return message
    seen.add(id)
    return fresh.get(id) ?? message
  })
  for (const message of live) {
    const id = idOf(message)
    if (id === undefined || !seen.has(id)) merged.push(message)
  }
  return merged
}
