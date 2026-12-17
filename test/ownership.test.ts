import { describe, expect, it } from "vitest"
import { startedBy, startedMetadata } from "../src/lib/ownership.ts"

describe("ownership", () => {
  it("round-trips the starter through session metadata", () => {
    expect(startedBy({ id: "ses_new", metadata: startedMetadata("ses_me") })).toBe("ses_me")
  })

  it("keeps the stamp under the plugin's own metadata key", () => {
    expect(startedMetadata("ses_me")).toEqual({ "opencode-messaging": { startedBy: "ses_me" } })
  })

  // sessions_remove deletes only sessions whose stamp names the caller, so
  // anything without a well-formed stamp must read as unowned.
  it("treats missing or malformed metadata as not started by anyone", () => {
    expect(startedBy(undefined)).toBeUndefined()
    expect(startedBy({ id: "s" })).toBeUndefined()
    expect(startedBy({ id: "s", metadata: {} })).toBeUndefined()
    expect(startedBy({ id: "s", metadata: { "opencode-messaging": "ses_me" } })).toBeUndefined()
    expect(startedBy({ id: "s", metadata: { "opencode-messaging": { startedBy: 7 } } })).toBeUndefined()
    expect(startedBy({ id: "s", metadata: { other: { startedBy: "ses_me" } } })).toBeUndefined()
  })
})
