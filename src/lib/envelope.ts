/**
 * The wire format for a cross-session message.
 *
 * Outbound messages are wrapped so the recipient knows who sent it and whether
 * an answer is wanted; inbound ones are unwrapped again on both halves of the
 * plugin so a thread reads as prose rather than markup.
 *
 * The reply line is deliberately not an unconditional "to reply, call ...".
 * Phrased that way it reads as an instruction, and polite models obey it: in
 * live testing a broadcast settled only after a round of acknowledgements of
 * acknowledgements. The sender states whether it wants an answer, and the
 * default asks for one only when the recipient has something the sender needs.
 */
import { TOOL, toolID } from "./names.ts"
import type { SenderContext, SessionLike } from "./types.ts"

/** Whether the sender wants an answer. */
export type Reply = "requested" | "optional" | "none"

export const REPLIES: readonly Reply[] = ["requested", "optional", "none"]

/** Normalises untrusted tool input to a Reply, defaulting to "optional". */
export const reply = (value: unknown): Reply =>
  REPLIES.includes(value as Reply) ? (value as Reply) : "optional"

/** metadata.source on every synthetic message this plugin delivers. */
export const SOURCE = "opencode-messaging"

/** Sources that mark a synthetic message as ours, including pre-rename history. */
export const isMessageSource = (source: unknown) => source === SOURCE || source === "peer"

/** The closing line that tells the recipient whether, and how, to answer. */
export function replyHint(mode: Reply, from: string) {
  const send = toolID(TOOL.send)
  if (mode === "requested") return `The sender asked for a reply. Answer with ${send} to="${from}".`
  if (mode === "none") return "No reply expected. Do not respond to this message."
  return (
    `If the sender needs something from you, answer with ${send} to="${from}". ` +
    "Do not reply just to acknowledge, thank, or confirm."
  )
}

/** Wraps a message so the recipient knows who sent it and whether to answer. */
export const envelope = (context: SenderContext, from: string, message: string, mode: Reply = "optional") =>
  [
    `<session-message from="${context.sessionID}" agent="${context.agent}" directory="${from}" reply="${mode}">`,
    message.trim(),
    "",
    replyHint(mode, context.sessionID),
    "</session-message>",
  ].join("\n")

/** Metadata carried alongside a synthetic message so the receiver can group it. */
export const provenance = (
  context: SenderContext,
  self: SessionLike | undefined,
  mode: Reply = "optional",
) => ({
  source: SOURCE,
  fromSessionID: context.sessionID,
  fromAgent: context.agent,
  fromDirectory: self?.location?.directory ?? "",
  reply: mode,
})

// Every closing line any version of the envelope has carried, matched exactly
// so prose that merely resembles one is left alone.
const HINT = new RegExp(
  "\\n*(?:" +
    [
      'To reply, call (?:peer_send|session_message_send) with to="[^"]*"\\.',
      'The sender asked for a reply\\. Answer with \\w+ to="[^"]*"\\.',
      "No reply expected\\. Do not respond to this message\\.",
      'If the sender needs something from you, answer with \\w+ to="[^"]*"\\. ' +
        "Do not reply just to acknowledge, thank, or confirm\\.",
    ].join("|") +
    ")\\s*$",
)

/**
 * Strips the envelope and its closing reply line, leaving the message body.
 * Safe on text that was never wrapped, and on envelopes from earlier versions
 * (`<peer>`, "To reply, call peer_send ..."), which stay in durable history.
 */
export function unwrap(text: string) {
  return text
    .replace(/^<(?:session-message|peer)\b[^>]*>\n?/, "")
    .replace(/\n?<\/(?:session-message|peer)>\s*$/, "")
    .replace(HINT, "")
    .trim()
}
