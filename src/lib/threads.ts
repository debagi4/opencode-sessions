/**
 * Per-peer conversation threads, derived from one session's own messages.
 *
 * Inbound messages are synthetic messages tagged with this plugin's
 * metadata.source; outbound ones are send (and explicitly addressed
 * broadcast) tool calls in assistant messages. Nothing extra is stored, so both
 * halves of the plugin can derive the same view. Every name the tools and the
 * source tag have ever had is recognised, because history is durable.
 */
import { isMessageSource, unwrap } from "./envelope.ts"
import { BROADCAST_TOOL_IDS, SEND_TOOL_IDS } from "./names.ts"

export type Direction = "in" | "out"

export interface Entry {
  readonly direction: Direction
  readonly text: string
  readonly time: number
}

export interface Thread {
  readonly peerID: string
  readonly entries: Entry[]
}

interface ThreadMessage {
  readonly type?: string
  readonly text?: unknown
  readonly time?: { readonly created?: number }
  readonly metadata?: { readonly source?: string; readonly fromSessionID?: string }
  readonly content?: unknown
}

interface ToolPart {
  readonly type?: string
  readonly name?: string
  readonly state?: { readonly input?: { readonly to?: unknown; readonly message?: unknown } }
}

/** Groups one session's messages into a two-way thread per peer, oldest first. */
export function threads(messages: readonly unknown[] | undefined): Thread[] {
  const grouped = new Map<string, Entry[]>()
  const add = (peerID: string, entry: Entry) => {
    const existing = grouped.get(peerID)
    if (existing) existing.push(entry)
    else grouped.set(peerID, [entry])
  }

  for (const raw of messages ?? []) {
    const message = (raw ?? {}) as ThreadMessage
    const time = message.time?.created ?? 0

    if (message.type === "synthetic" && isMessageSource(message.metadata?.source)) {
      const from = message.metadata.fromSessionID
      if (from) add(from, { direction: "in", text: unwrap(String(message.text ?? "")), time })
      continue
    }

    if (message.type === "assistant" && Array.isArray(message.content)) {
      for (const rawPart of message.content as unknown[]) {
        const part = (rawPart ?? {}) as ToolPart
        if (part.type !== "tool") continue
        const input = part.state?.input
        const text = String(input?.message ?? "").trim()
        if (SEND_TOOL_IDS.includes(part.name ?? "")) {
          if (typeof input?.to === "string" && input.to) add(input.to, { direction: "out", text, time })
        } else if (BROADCAST_TOOL_IDS.includes(part.name ?? "") && Array.isArray(input?.to)) {
          // A broadcast with no `to` list went to whoever matched at the time,
          // which history does not record; only addressed ones can be threaded.
          for (const to of input.to)
            if (typeof to === "string" && to) add(to, { direction: "out", text, time })
        }
      }
    }
  }

  return [...grouped.entries()]
    .map(([peerID, entries]) => ({ peerID, entries: entries.toSorted((a, b) => a.time - b.time) }))
    .toSorted((a, b) => (b.entries.at(-1)?.time ?? 0) - (a.entries.at(-1)?.time ?? 0))
}
