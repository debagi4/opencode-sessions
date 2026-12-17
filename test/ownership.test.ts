import { describe, expect, it } from "vitest"
import { startedBy, startedMetadata } from "../src/lib/ownership.ts"

describe("ownership", () => {
  it("round-trips the starter through session metadata", () => {
    expect(startedBy({ id: "ses_new", metadata: startedMetadata("ses_me") })).toBe("ses_me")
  })

  it("keeps the stamp under the plugin's own metadata key", () => {
    expect(startedMetadata("ses_me")).toEqual({ "opencode-sessions": { startedBy: "ses_me" } })
  })

  // sessions_delete deletes only sessions whose stamp names the caller, so
  // anything without a well-formed stamp must read as unowned.
  it("treats missing or malformed metadata as not started by anyone", () => {
    expect(startedBy(undefined)).toBeUndefined()
    expect(startedBy({ id: "s" })).toBeUndefined()
    expect(startedBy({ id: "s", metadata: {} })).toBeUndefined()
    expect(startedBy({ id: "s", metadata: { "opencode-sessions": "ses_me" } })).toBeUndefined()
    expect(startedBy({ id: "s", metadata: { "opencode-sessions": { startedBy: 7 } } })).toBeUndefined()
    expect(startedBy({ id: "s", metadata: { other: { startedBy: "ses_me" } } })).toBeUndefined()
  })

  // Metadata is durable: sessions started before the package was renamed carry
  // the old key and must still belong to their starter.
  it("reads the stamp written under the pre-rename key", () => {
    expect(startedBy({ id: "s", metadata: { "opencode-messaging": { startedBy: "ses_me" } } })).toBe("ses_me")
  })

  // The bug this exists for: OpenCode copies metadata into forks and subagent
  // children, so a person's fork of a started session carried the stamp and
  // could be deleted by the starter.
  it("does not count a fork or a subagent child as started, even with the stamp copied in", () => {
    const stamped = { metadata: startedMetadata("ses_me") }
    expect(startedBy({ id: "ses_fork", ...stamped, fork: { sessionID: "ses_new" } })).toBeUndefined()
    expect(startedBy({ id: "ses_child", ...stamped, parentID: "ses_new" })).toBeUndefined()
  })
})
