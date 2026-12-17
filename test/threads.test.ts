import { describe, expect, it } from "vitest"
import { envelope, SOURCE } from "../src/lib/envelope.ts"
import { threads } from "../src/lib/threads.ts"

const inbound = (from: string, message: string, created: number) => ({
  type: "synthetic",
  time: { created },
  metadata: { source: SOURCE, fromSessionID: from },
  text: envelope({ sessionID: from, agent: "build" }, "other", message),
})

const outbound = (to: string, message: string, created: number) => ({
  type: "assistant",
  time: { created },
  content: [
    { type: "text", text: "on it" },
    { type: "tool", name: "sessions_send", state: { input: { to, message } } },
  ],
})

describe("threads", () => {
  it("returns nothing for empty or missing input", () => {
    expect(threads([])).toEqual([])
    expect(threads(undefined)).toEqual([])
  })

  it("groups inbound synthetics by fromSessionID, unwrapped", () => {
    const [thread, ...rest] = threads([inbound("ses_a", "hello there", 10)])
    expect(rest).toHaveLength(0)
    expect(thread).toEqual({
      peerID: "ses_a",
      entries: [{ direction: "in", text: "hello there", time: 10 }],
    })
  })

  it("groups outbound sessions_send tool calls by state.input.to", () => {
    expect(threads([outbound("ses_b", "  ping  ", 20)])).toEqual([
      { peerID: "ses_b", entries: [{ direction: "out", text: "ping", time: 20 }] },
    ])
  })

  it("interleaves both directions oldest-first within a thread", () => {
    const result = threads([
      inbound("ses_a", "third", 30),
      outbound("ses_a", "first", 10),
      inbound("ses_a", "second", 20),
    ])
    expect(result).toHaveLength(1)
    expect(result[0]?.entries.map((e) => [e.direction, e.text, e.time])).toEqual([
      ["out", "first", 10],
      ["in", "second", 20],
      ["in", "third", 30],
    ])
  })

  it("orders threads by most recent activity first", () => {
    const result = threads([
      inbound("ses_old", "stale", 5),
      inbound("ses_new", "fresh", 100),
      inbound("ses_mid", "middle", 50),
    ])
    expect(result.map((t) => t.peerID)).toEqual(["ses_new", "ses_mid", "ses_old"])
  })

  it("ignores synthetics that are not peer messages", () => {
    expect(threads([{ type: "synthetic", text: '<shell command="ls">', time: { created: 1 } }])).toEqual([])
    expect(
      threads([{ type: "synthetic", metadata: { source: "peer" }, text: "no sender", time: { created: 1 } }]),
    ).toEqual([])
  })

  it("ignores unrelated tool calls and sessions_send with no target", () => {
    const messages = [
      {
        type: "assistant",
        time: { created: 1 },
        content: [
          { type: "tool", name: "bash", state: { input: { to: "ses_a", message: "nope" } } },
          { type: "tool", name: "sessions_send", state: { input: { message: "no target" } } },
          { type: "tool", name: "sessions_send" },
        ],
      },
    ]
    expect(threads(messages)).toEqual([])
  })

  it("defaults a missing timestamp to zero and survives junk entries", () => {
    expect(
      threads([
        undefined,
        null,
        7,
        { type: "synthetic", metadata: { source: "peer", fromSessionID: "ses_a" } },
      ]),
    ).toEqual([{ peerID: "ses_a", entries: [{ direction: "in", text: "", time: 0 }] }])
  })

  // Session history is durable: threads written before each rename keep
  // their tool names and source tag forever.
  it("threads history written under earlier tool names and source tags", () => {
    const legacy = [
      {
        type: "synthetic",
        time: { created: 1 },
        metadata: { source: "peer", fromSessionID: "ses_old" },
        text: '<peer from="ses_old" agent="build" directory="x">\nhi\n\nTo reply, call peer_send with to="ses_old".\n</peer>',
      },
      {
        type: "assistant",
        time: { created: 2 },
        content: [{ type: "tool", name: "peer_send", state: { input: { to: "ses_old", message: "v1" } } }],
      },
      {
        type: "assistant",
        time: { created: 3 },
        content: [
          { type: "tool", name: "session_message_send", state: { input: { to: "ses_old", message: "v2" } } },
        ],
      },
    ]
    expect(threads(legacy)).toEqual([
      {
        peerID: "ses_old",
        entries: [
          { direction: "in", text: "hi", time: 1 },
          { direction: "out", text: "v1", time: 2 },
          { direction: "out", text: "v2", time: 3 },
        ],
      },
    ])
  })

  it("threads an addressed broadcast to each recipient and skips an unaddressed one", () => {
    const messages = [
      {
        type: "assistant",
        time: { created: 5 },
        content: [
          {
            type: "tool",
            name: "sessions_broadcast",
            state: { input: { to: ["ses_a", "ses_b"], message: "status?" } },
          },
          { type: "tool", name: "sessions_broadcast", state: { input: { message: "to everyone" } } },
        ],
      },
    ]
    expect(
      threads(messages)
        .map((thread) => thread.peerID)
        .toSorted(),
    ).toEqual(["ses_a", "ses_b"])
    for (const thread of threads(messages))
      expect(thread.entries).toEqual([{ direction: "out", text: "status?", time: 5 }])
  })
})
