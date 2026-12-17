import { describe, expect, it } from "vitest"
import { fetchHistory, merge, type ListPage } from "../src/lib/history.ts"

/**
 * A fake service holding `total` messages (m0 oldest), paged by an opaque
 * cursor that, like the real one, carries the order set by the first request.
 */
function service(total: number) {
  const ascending = Array.from({ length: total }, (_, i) => ({ id: `m${i}` }))
  const calls: Parameters<ListPage>[0][] = []
  let order: "asc" | "desc" = "asc"
  const list: ListPage = async (input) => {
    calls.push(input)
    if (!input.cursor) order = input.order ?? "asc"
    const all = order === "desc" ? ascending.toReversed() : ascending
    const start = input.cursor ? Number(input.cursor) : 0
    const limit = input.limit ?? 50
    const data = all.slice(start, start + limit)
    const end = start + data.length
    return { data, cursor: { next: end < total ? String(end) : null } }
  }
  return { list, calls }
}

describe("fetchHistory", () => {
  it("pages through every message, oldest first", async () => {
    const { list } = service(450)
    const messages = await fetchHistory(list, "ses_a")
    expect(messages).toHaveLength(450)
    expect(messages[0]).toEqual({ id: "m0" })
    expect(messages.at(-1)).toEqual({ id: "m449" })
  })

  // The service rejects a cursor combined with an order.
  it("sets the order only on the first request", async () => {
    const { list, calls } = service(450)
    await fetchHistory(list, "ses_a")
    expect(calls[0]).toMatchObject({ sessionID: "ses_a", order: "desc" })
    expect(calls[0]?.cursor).toBeUndefined()
    for (const call of calls.slice(1)) {
      expect(call.order).toBeUndefined()
      expect(call.cursor).toBeDefined()
    }
  })

  // Keeping the newest keeps the fetch contiguous with the live cache, which
  // is itself the newest window; keeping the oldest left a hole in between.
  it("stops at the cap, keeping exactly the newest messages, oldest first", async () => {
    const { list, calls } = service(10_000)
    const messages = await fetchHistory(list, "ses_a", 600)
    expect(messages).toHaveLength(600)
    expect(messages[0]).toEqual({ id: "m9400" })
    expect(messages.at(-1)).toEqual({ id: "m9999" })
    expect(calls).toHaveLength(3)
  })

  it("trims to the cap when it falls inside a page", async () => {
    const messages = await fetchHistory(service(1_000).list, "ses_a", 250)
    expect(messages).toHaveLength(250)
    expect(messages[0]).toEqual({ id: "m750" })
  })

  it("accepts a bare array page and an empty response", async () => {
    expect(await fetchHistory(async () => [{ id: "x" }], "ses_a")).toEqual([{ id: "x" }])
    expect(await fetchHistory(async () => undefined, "ses_a")).toEqual([])
  })
})

describe("merge", () => {
  it("keeps fetched order and lets the live copy of a message win", () => {
    const fetched = [
      { id: "a", v: 1 },
      { id: "b", v: 1 },
    ]
    const live = [{ id: "b", v: 2 }]
    expect(merge(fetched, live)).toEqual([
      { id: "a", v: 1 },
      { id: "b", v: 2 },
    ])
  })

  it("appends messages that arrived after the fetch", () => {
    expect(merge([{ id: "a" }], [{ id: "a" }, { id: "c" }])).toEqual([{ id: "a" }, { id: "c" }])
  })

  // The bug this exists for: the live cache is a recent window, so the
  // conversation's opening messages exist only in the fetched history.
  it("keeps old messages the live window no longer holds", () => {
    expect(merge([{ id: "first" }, { id: "recent" }], [{ id: "recent" }])).toEqual([
      { id: "first" },
      { id: "recent" },
    ])
  })

  it("passes through messages without ids", () => {
    expect(merge([{ x: 1 }], [{ y: 2 }])).toEqual([{ x: 1 }, { y: 2 }])
  })

  // The bug: reverting past a message removed it from the live cache, but the
  // fetched copy kept it in the thread.
  it("drops a fetched message the live window no longer holds, as after a revert", () => {
    expect(
      merge([{ id: "old" }, { id: "a" }, { id: "reverted" }, { id: "b" }], [{ id: "a" }, { id: "b" }]),
    ).toEqual([{ id: "old" }, { id: "a" }, { id: "b" }])
  })

  it("keeps everything fetched while the live cache is still empty", () => {
    expect(merge([{ id: "a" }, { id: "b" }], [])).toEqual([{ id: "a" }, { id: "b" }])
  })
})
