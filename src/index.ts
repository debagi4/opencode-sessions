/**
 * opencode-messaging — cross-session communication for OpenCode 2.
 *
 * Adds tools, in the `sessions` tool namespace, so an agent can see, read, and
 * message other sessions in the same background service — and, when enabled,
 * start and clean up sessions of its own:
 *
 *   sessions_list       — enumerate other sessions
 *   sessions_read       — read another session's recent conversation
 *   sessions_send       — deliver a message to another session
 *   sessions_broadcast  — deliver the same message to several sessions
 *   sessions_start      — start an independent top-level session   (start: true)
 *   sessions_delete     — delete a session this one started        (start: true)
 *
 * sessions_read, sessions_start and sessions_delete each declare their own
 * permission action. The two sending tools share the single "sessions_send"
 * action, mirroring how OpenCode gives edit/write/apply_patch one "edit"
 * action: denying it must deny all outbound messaging, or an agent simply
 * reaches for whichever verb was left enabled.
 *
 * Configuration (plugin options, all optional — passed through the `options`
 * of this package's entry in the OpenCode config's `plugins` list):
 *
 *   accept  "same-directory" (default) | "any" | "none"
 *           which existing sessions may be messaged
 *   start   register sessions_start and sessions_delete (default false)
 *   fanout  maximum sessions_broadcast recipients (default 10)
 *   rates   per-session send budgets, e.g. { "broadcast": { "limit": 3, "minutes": 2 } }
 *           defaults: send 20/5m, broadcast 3/2m. sessions_start is not rate
 *           limited — it creates work rather than trading messages.
 *
 * Delivery rides OpenCode's durable session inbox. By default a message lands
 * when the recipient finishes what it is doing; `interrupt: true` ("steer" to
 * OpenCode) lands at its next safe point between steps instead — after a
 * running tool call, never during one. An idle recipient gets either at once.
 *
 * Every message carries its sender's session id and says whether an answer is
 * expected; replies are ordinary sessions_send calls in the other direction.
 */
import { readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { envelope, expectsReply, provenance, type ExpectsReply } from "./lib/envelope.ts"
import { ago, basename, where } from "./lib/format.ts"
import { NAMESPACE, PERMISSION, TOOL, toolID, type ToolName } from "./lib/names.ts"
import { startedBy, startedMetadata } from "./lib/ownership.ts"
import { collectPages } from "./lib/paging.ts"
import { assertDeliverable, policy } from "./lib/policy.ts"
import { rateLimit } from "./lib/rate.ts"
import { render } from "./lib/transcript.ts"
import type { SenderContext, SessionLike } from "./lib/types.ts"

/**
 * The slice of the plugin context opencode-messaging actually uses.
 *
 * The host's own `Plugin.Context` is far wider and its tool-draft generics are
 * effect-schema derived; declaring the members this plugin touches keeps our
 * call sites checked without pretending to restate the host's API.
 */
interface ToolDraft {
  add(tool: {
    name: string
    description: string
    options?: { codemode?: boolean; namespace?: string; permission?: string }
    input: Record<string, unknown>
    execute: (input: any, context: SenderContext) => Promise<{ content: string }>
  }): void
}

interface PluginContext {
  readonly options?: Record<string, unknown>
  readonly tool: { transform: (transform: (draft: ToolDraft) => void) => Promise<void> | void }
  readonly session: {
    create: (input: Record<string, unknown>) => Promise<{ id?: string; data?: { id?: string } }>
    synthetic: (input: Record<string, unknown>) => Promise<unknown>
  }
}

const SERVICE = join(
  process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"),
  "opencode",
  "service.json",
)

/** A broadcast recipient, or a placeholder for an id that matched no session. */
type BroadcastTarget = SessionLike & { readonly missing?: boolean }

const SESSION_LIMIT = 40
const TOTAL_CHARS = 12_000

const LIST = toolID(TOOL.list)
const READ = toolID(TOOL.read)
const SEND = toolID(TOOL.send)
const BROADCAST = toolID(TOOL.broadcast)
const START = toolID(TOOL.start)
const DELETE = toolID(TOOL.delete)

/** Registration options for one of this plugin's tools. */
const options = (permission?: string) => ({
  codemode: false,
  namespace: NAMESPACE,
  ...(permission ? { permission } : {}),
})

const EXPECTS_REPLY_INPUT = {
  type: "string",
  enum: ["yes", "if_useful", "no"],
  description:
    "Whether you expect an answer; the recipient is shown this. yes: you are asking something. " +
    "no: an announcement, or an answer that itself needs no response. if_useful (default): answer " +
    "only with something you need. Never expect a reply to an acknowledgement.",
}

const INTERRUPT_INPUT = {
  type: "boolean",
  description:
    "false (default): the message waits until the recipient finishes what it is doing — its whole " +
    "current run, not just one step. true: it lands at the recipient's next safe point between " +
    "steps, after any running tool call finishes. Only for genuinely urgent messages. An idle " +
    "recipient receives it immediately either way.",
}

// The session list, message history, interrupt and delete are not on the
// plugin's session domain, so they go over HTTP to the same background service
// this plugin is running inside. The registration file is written by the
// service and is re-read per call so a service restart does not strand the
// plugin.
async function api(path: string, method: "GET" | "POST" | "DELETE" = "GET") {
  const service = (() => {
    try {
      return JSON.parse(readFileSync(SERVICE, "utf8"))
    } catch {
      throw new Error(`cannot reach the opencode service: ${SERVICE} is missing or unreadable`)
    }
  })()

  const response = await fetch(`${service.url}${path}`, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`,
    },
  }).catch(() => {
    throw new Error(`cannot reach the opencode service at ${service.url}`)
  })

  if (response.status === 404) throw new Error("no such session")
  if (!response.ok) throw new Error(`opencode service returned ${response.status} for ${method} ${path}`)
  const text = await response.text()
  return text ? JSON.parse(text) : {}
}

const SESSION_PAGE = 200

// Every session the service knows. Unpaged, /api/session returns only the
// newest 50 — an older session would be invisible to sessions_list and
// "not found" to sessions_send.
const sessions = (): Promise<SessionLike[]> =>
  collectPages<SessionLike>(
    (cursor) =>
      api(`/api/session?limit=${SESSION_PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`),
    SESSION_PAGE,
  )

// `/api/session/active` returns { data: { [sessionID]: { type: "running" } } }.
const running = (): Promise<Record<string, unknown>> =>
  api("/api/session/active")
    .then((body) => body.data ?? {})
    .catch(() => ({}))

/** The parts of a delivery report that differ by timing and reply expectation. */
function delivered(interrupt: boolean, mode: ExpectsReply) {
  return [
    interrupt
      ? "It will reach that session at its next safe point between steps."
      : "It will be picked up when that session finishes what it is doing.",
    mode === "no"
      ? "You said no reply is expected."
      : "Any reply arrives as a message in this session — end your turn rather than waiting for it.",
  ].join(" ")
}

export default {
  id: "opencode-messaging",
  setup: async (ctx: PluginContext) => {
    const add =
      (
        name: ToolName,
        permission: string | undefined,
        tool: Omit<Parameters<ToolDraft["add"]>[0], "name" | "options">,
      ) =>
      (draft: ToolDraft) =>
        draft.add({ ...tool, name, options: options(permission) })

    await ctx.tool.transform((tools: ToolDraft) => {
      add(TOOL.list, undefined, {
        description:
          "List other OpenCode sessions available for cross-session communication. Returns each " +
          "session's id, directory, agent, model and effort level (model#effort), how long since it " +
          'was last active, whether it is running right now, and "started by you" for sessions this ' +
          `one started with ${START} — the only ones ${DELETE} will delete. Titles are ` +
          "auto-generated and often duplicated, so always address a session by id.",
        input: {
          type: "object",
          properties: {
            all: {
              type: "boolean",
              description:
                "Include subagent sessions and sessions from other directories. Defaults to false, " +
                "which lists only top-level sessions in this session's directory.",
            },
          },
        },
        execute: async (input: { all?: boolean }, context: SenderContext) => {
          const [all, active] = await Promise.all([sessions(), running()])
          const self = all.find((s: SessionLike) => s.id === context.sessionID)

          const peers = all
            .filter((s: SessionLike) => s.id !== context.sessionID)
            .filter((s: SessionLike) => input.all || !s.parentID)
            .filter(
              (s: SessionLike) => input.all || !self || s.location?.directory === self.location?.directory,
            )
            .toSorted((a: SessionLike, b: SessionLike) => (b.time?.updated ?? 0) - (a.time?.updated ?? 0))
            .slice(0, SESSION_LIMIT)

          if (peers.length === 0)
            return {
              content: input.all
                ? "No other sessions exist in this service."
                : "No other sessions in this directory. Retry with all=true to search every directory.",
            }

          const lines = peers.map((s: SessionLike) => {
            const tags = [
              active[s.id] ? "running" : "",
              s.parentID ? "subagent" : "",
              startedBy(s) === context.sessionID ? "started by you" : "",
              ago(s.time?.updated),
            ].filter(Boolean)
            return `${s.id}  [${where(s)}] (${tags.join(", ")})  ${s.title ?? ""}`
          })

          return { content: lines.join("\n") }
        },
      })(tools)

      add(TOOL.read, PERMISSION.read, {
        description:
          "Read another session's recent conversation without disturbing it: no side effects, and it " +
          "works while the session is busy. Prefer it to messaging whenever the answer is already in " +
          "that session's history. Shows user and assistant text, messages from other sessions, and " +
          "shell commands collapsed to one line; reasoning and other tool calls are omitted. Works on " +
          `any session id from ${LIST}, including subagents (all=true).`,
        input: {
          type: "object",
          properties: {
            session: { type: "string", description: `Target session id, from ${LIST}.` },
            limit: {
              type: "number",
              description: "How many recent messages to read. Defaults to 10, max 50.",
            },
          },
          required: ["session"],
        },
        execute: async (input: { session: string; limit?: number }, context: SenderContext) => {
          if (input.session === context.sessionID)
            throw new Error(`${READ} cannot target the current session; you already have its history`)

          const limit = Math.min(Math.max(Math.floor(input.limit ?? 10), 1), 50)
          const body = await api(
            `/api/session/${encodeURIComponent(input.session)}/message?limit=${limit}&order=desc`,
          )

          const blocks = (body.data ?? [])
            .map(render)
            .filter((block: string | null): block is string => Boolean(block))
            .toReversed()

          if (blocks.length === 0) return { content: "Session has no readable messages yet." }

          // Keep the most recent messages when the transcript is large.
          const kept: string[] = []
          let total = 0
          for (const block of blocks.toReversed()) {
            if (total + block.length > TOTAL_CHARS) break
            kept.unshift(block)
            total += block.length
          }
          const dropped = blocks.length - kept.length

          return {
            content: (dropped > 0 ? [`(${dropped} older messages omitted)`, ...kept] : kept).join("\n\n"),
          }
        },
      })(tools)

      add(TOOL.send, PERMISSION.send, {
        description:
          "Send a message to an independent, user-visible OpenCode session. The recipient handles it " +
          `in its own conversation and may answer with ${SEND}. This is asynchronous cross-session ` +
          "correspondence, not delegation: use a subagent when work should return a result to this " +
          "session. Do not send acknowledgements, thanks or confirmations — message only when you " +
          "have something the recipient needs. The recipient is shown whether you expect a reply.",
        input: {
          type: "object",
          properties: {
            to: { type: "string", description: `Target session id, from ${LIST}.` },
            message: {
              type: "string",
              description:
                "What to say. Include enough context to stand alone — the session cannot see your " +
                "conversation, only this message.",
            },
            expects_reply: EXPECTS_REPLY_INPUT,
            interrupt: INTERRUPT_INPUT,
          },
          required: ["to", "message"],
        },
        execute: async (
          input: { to: string; message: string; expects_reply?: ExpectsReply; interrupt?: boolean },
          context: SenderContext,
        ) => {
          if (input.to === context.sessionID) throw new Error(`${SEND} cannot target the current session`)
          if (!input.message?.trim()) throw new Error(`${SEND} requires a non-empty message`)

          const interrupt = input.interrupt === true
          const mode = expectsReply(input.expects_reply)
          const all = await sessions()
          const target = all.find((s: SessionLike) => s.id === input.to)
          if (!target) throw new Error(`no session with id ${input.to} — call ${LIST} for current ids`)

          const self = all.find((s: SessionLike) => s.id === context.sessionID)
          assertDeliverable(ctx, self, target)
          rateLimit(ctx, "send", context.sessionID)
          const from = basename(self?.location?.directory ?? "")

          await ctx.session.synthetic({
            sessionID: input.to,
            description: `Message from ${from}/${context.agent}`,
            delivery: interrupt ? "steer" : "queue",
            resume: true,
            metadata: provenance(context, self, mode),
            text: envelope(context, from, input.message, mode),
          })

          return {
            content: `Delivered to ${input.to} [${where(target)}]. ${delivered(interrupt, mode)}`,
          }
        },
      })(tools)

      add(TOOL.broadcast, PERMISSION.send, {
        description:
          "Send the same message to several sessions at once. Name the recipients in `to`, or pass " +
          "all=true to reach every top-level session in this directory; one of the two is required. " +
          "Each recipient handles it independently, is shown whether you expect a reply, and any " +
          `replies arrive here as separate messages. Prefer ${SEND} for a single target, and ` +
          `${READ} when the answer is already in a session's history.`,
        input: {
          type: "object",
          properties: {
            message: { type: "string", description: "What to say. It must stand alone for every recipient." },
            to: {
              type: "array",
              items: { type: "string" },
              description: `Session ids to message, from ${LIST}.`,
            },
            all: {
              type: "boolean",
              description: "Reach every top-level session in this directory instead of naming them in `to`.",
            },
            expects_reply: EXPECTS_REPLY_INPUT,
            interrupt: INTERRUPT_INPUT,
          },
          required: ["message"],
        },
        execute: async (
          input: {
            message: string
            to?: string[]
            all?: boolean
            expects_reply?: ExpectsReply
            interrupt?: boolean
          },
          context: SenderContext,
        ) => {
          if (!input.message?.trim()) throw new Error(`${BROADCAST} requires a non-empty message`)

          // Reaching everyone must be a decision, not the default of a forgotten `to`.
          if (!input.to?.length && input.all !== true)
            throw new Error(
              `${BROADCAST} needs recipients: name them in \`to\` (ids from ${LIST}), or pass all=true ` +
                "to reach every top-level session in this directory.",
            )

          const interrupt = input.interrupt === true
          const mode = expectsReply(input.expects_reply)
          const all = await sessions()
          const self = all.find((s: SessionLike) => s.id === context.sessionID)

          const targets: BroadcastTarget[] = (
            input.to?.length
              ? input.to.map((id) => all.find((s: SessionLike) => s.id === id) ?? { id, missing: true })
              : all.filter(
                  (s: SessionLike) =>
                    s.id !== context.sessionID &&
                    !s.parentID &&
                    (!self || s.location?.directory === self.location?.directory),
                )
          ).filter((s: BroadcastTarget) => s.id !== context.sessionID)

          if (targets.length === 0) return { content: "No recipients matched — nothing was sent." }

          const limit = policy(ctx).fanout
          if (targets.length > limit)
            throw new Error(
              `${BROADCAST} would reach ${targets.length} sessions, above the configured fanout limit of ${limit}`,
            )

          rateLimit(ctx, "broadcast", context.sessionID)
          const from = basename(self?.location?.directory ?? "")
          const results = await Promise.all(
            targets.map(async (target: BroadcastTarget) => {
              if (target.missing) return `${target.id} — no such session`
              try {
                assertDeliverable(ctx, self, target)
                await ctx.session.synthetic({
                  sessionID: target.id,
                  description: `Broadcast from ${from}/${context.agent}`,
                  delivery: interrupt ? "steer" : "queue",
                  resume: true,
                  metadata: { ...provenance(context, self, mode), broadcast: true },
                  text: envelope(context, from, input.message, mode),
                })
                return `${target.id} [${where(target)}] — delivered`
              } catch (error: unknown) {
                return `${target.id} — failed: ${(error as { message?: string } | undefined)?.message ?? "unknown error"}`
              }
            }),
          )

          return {
            content: [
              `Broadcast to ${targets.length} session(s):`,
              ...results,
              delivered(interrupt, mode),
            ].join("\n"),
          }
        },
      })(tools)

      if (!policy(ctx).start) return

      add(TOOL.start, PERMISSION.start, {
        description:
          "Start an independent, persistent, user-visible OpenCode session in a directory and send " +
          "its first message. Use it when the work should become its own lasting conversation that " +
          "the user can open and continue. It uses that directory's configuration. No result comes " +
          `back automatically — it reports to you only if it chooses to message you with ${SEND}. ` +
          "When you need a result returned to this session, use a subagent instead. A session you " +
          `start can later be deleted with ${DELETE}.`,
        input: {
          type: "object",
          properties: {
            directory: {
              type: "string",
              description: "Absolute path the new session should work in. Must already exist.",
            },
            message: { type: "string", description: "The opening message for the new session." },
            expects_reply: EXPECTS_REPLY_INPUT,
            title: {
              type: "string",
              description: `Optional title, so it is recognisable in ${LIST}.`,
            },
            agent: {
              type: "string",
              description: "Optional agent id, e.g. build or plan. Defaults to the host default.",
            },
          },
          required: ["directory", "message"],
        },
        execute: async (
          input: {
            directory: string
            message: string
            expects_reply?: ExpectsReply
            title?: string
            agent?: string
          },
          context: SenderContext,
        ) => {
          if (!input.message?.trim()) throw new Error(`${START} requires a non-empty message`)
          if (!isAbsolute(input.directory)) throw new Error("directory must be an absolute path")
          if (!statSync(input.directory, { throwIfNoEntry: false })?.isDirectory())
            throw new Error(`no such directory: ${input.directory}`)

          const mode = expectsReply(input.expects_reply)
          const created = await ctx.session.create({
            location: { directory: input.directory },
            metadata: startedMetadata(context.sessionID),
            ...(input.title ? { title: input.title } : {}),
            ...(input.agent ? { agent: input.agent } : {}),
          })

          const id = created?.id ?? created?.data?.id
          if (!id) throw new Error("session was created but no id was returned")

          const self = (await sessions()).find((s: SessionLike) => s.id === context.sessionID)
          const from = basename(self?.location?.directory ?? "")

          await ctx.session.synthetic({
            sessionID: id,
            description: `Opening message from ${from}/${context.agent}`,
            delivery: "queue",
            resume: true,
            metadata: { ...provenance(context, self, mode), started: true },
            text: envelope(context, from, input.message, mode),
          })

          return {
            content:
              `Started ${id} in ${input.directory}${input.agent ? ` on the ${input.agent} agent` : ""} and sent ` +
              `the opening message. It is a normal session — you can ${READ} it, and ${DELETE} it when ` +
              "it is no longer needed. " +
              (mode === "no" ? "You said no reply is expected." : "Any reply will arrive here as a message."),
          }
        },
      })(tools)

      add(TOOL.delete, PERMISSION.delete, {
        description:
          `Permanently delete a session that this session started with ${START}, along with its ` +
          "subagent sessions. Use it to clean up sessions whose work is finished. It refuses any " +
          "session this one did not start, and a running session unless force is set. This cannot " +
          "be undone.",
        input: {
          type: "object",
          properties: {
            session: {
              type: "string",
              description: `Id of a session you started, from ${START} or ${LIST}.`,
            },
            force: {
              type: "boolean",
              description: "Interrupt the session first if it is running. Defaults to false.",
            },
          },
          required: ["session"],
        },
        execute: async (input: { session: string; force?: boolean }, context: SenderContext) => {
          if (input.session === context.sessionID)
            throw new Error(`${DELETE} cannot delete the current session`)

          const id = encodeURIComponent(input.session)
          const target: SessionLike = await api(`/api/session/${id}`).then((body) => body.data ?? body)
          if (startedBy(target) !== context.sessionID)
            throw new Error(
              `${input.session} was not started by this session, so ${DELETE} will not delete it. ` +
                `It only deletes sessions this session created with ${START}.`,
            )

          if ((await running())[input.session]) {
            if (!input.force)
              throw new Error(`${input.session} is running. Pass force: true to interrupt and delete it.`)
            await api(`/api/session/${id}/interrupt`, "POST")
          }

          await api(`/api/session/${id}`, "DELETE")
          return { content: `Deleted ${input.session} [${where(target)}] and its subagent sessions.` }
        },
      })(tools)
    })
  },
}
