import { describe, expect, it } from "vitest"
import { collectPages } from "../src/lib/paging.ts"

/** A fake list endpoint over `total` items that, like the real one, always returns a next cursor. */
function endpoint(total: number, pageSize: number) {
  const cursors: (string | undefined)[] = []
  const fetchPage = async (cursor: string | undefined) => {
    cursors.push(cursor)
    const start = cursor ? Number(cursor) : 0
    const data = Array.from({ length: Math.max(0, Math.min(pageSize, total - start)) }, (_, i) => start + i)
    return { data, cursor: { next: String(start + data.length) } }
  }
  return { fetchPage, cursors }
}

describe("collectPages", () => {
  // The bug this exists for: the service's default page is the newest 50.
  it("collects past the first page", async () => {
    const { fetchPage } = endpoint(164, 50)
    expect(await collectPages(fetchPage, 50)).toHaveLength(164)
  })

  it("stops on a short page even though a next cursor is always present", async () => {
    const { fetchPage, cursors } = endpoint(120, 50)
    await collectPages(fetchPage, 50)
    expect(cursors).toEqual([undefined, "50", "100"])
  })

  it("makes one extra request when the total is an exact multiple of the page size", async () => {
    const { fetchPage, cursors } = endpoint(100, 50)
    expect(await collectPages(fetchPage, 50)).toHaveLength(100)
    expect(cursors).toHaveLength(3)
  })

  it("stops at the page cap", async () => {
    const { fetchPage } = endpoint(10_000, 10)
    expect(await collectPages(fetchPage, 10, 3)).toHaveLength(30)
  })

  it("stops when the cursor is missing", async () => {
    expect(await collectPages(async () => ({ data: [1, 2] }), 2)).toEqual([1, 2])
  })
})
