/**
 * Which session started which.
 *
 * `sessions_start` stamps the new session's own metadata — opaque to OpenCode
 * and durable — with the id of the session that started it. `sessions_remove`
 * deletes only sessions the caller started, so an agent can clean up after
 * itself but can never destroy a conversation a person (or another agent)
 * owns. Deletion is irreversible and takes child sessions with it, which is
 * why this is the only scope it gets.
 */
import { METADATA_KEY } from "./names.ts"
import type { SessionLike } from "./types.ts"

/** The metadata `sessions_start` attaches to a session it creates. */
export const startedMetadata = (starter: string) => ({ [METADATA_KEY]: { startedBy: starter } })

/** The session that started this one through sessions_start, if any. */
export function startedBy(session: SessionLike | undefined): string | undefined {
  const own = session?.metadata?.[METADATA_KEY]
  if (!own || typeof own !== "object") return undefined
  const starter = (own as { startedBy?: unknown }).startedBy
  return typeof starter === "string" ? starter : undefined
}
