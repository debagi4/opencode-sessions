# opencode-messaging

Cross-session messaging for **OpenCode 2**. Sessions running in the same background
service can list each other, read each other's transcripts, and send each other
messages — and, if you enable it, start new sessions and clean them up again. A
`/messages` view in the TUI reads the threads that result.

OpenCode 2 runs every session inside one background service and already has a durable
per-session inbox, built so a finished subagent can wake its parent. Messaging another
session is the same operation with a different caller, so this is a plugin — no fork,
no patch.

> Requires OpenCode 2 (tested on 2.5.1). It does **not** work on OpenCode 1, whose
> plugin API has no tool hook and no session access.

## Install

Add the package to the `plugins` list in `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [{ "package": "@jmfirth/opencode-messaging", "options": {} }],
}
```

Both halves install together — the package exports `./server` and `./tui`, and OpenCode
loads each where it belongs. Plugins hot-reload; nothing to restart.

`opencode plugin add @jmfirth/opencode-messaging` also works, but adds a plain string
entry. Use the object form above whenever you want to set [options](#configuration):
options reach the plugin **only** through its own entry in `plugins`.

<details>
<summary>From a checkout instead</summary>

```bash
git clone https://github.com/jmfirth/opencode-messaging
cd opencode-messaging && npm install
```

Then point the entry at the checkout:

```jsonc
{ "plugins": [{ "package": "file:///absolute/path/to/opencode-messaging", "options": {} }] }
```

OpenCode loads it in place and watches it, so saving a source file reloads the plugin.
</details>

## Tools

Every tool lives in the `sessions` tool namespace, so the model sees `sessions_<verb>`.

| Tool                 | What it does                                                        | Permission        |
| -------------------- | ------------------------------------------------------------------- | ----------------- |
| `sessions_list`      | Enumerate other sessions — id, directory, agent, model#effort, idle | —                 |
| `sessions_read`      | Read another session's recent transcript without disturbing it      | `sessions_read`   |
| `sessions_send`      | Deliver a message to one independent session                        | `sessions_send`   |
| `sessions_broadcast` | Deliver the same message to many independent sessions               | `sessions_send`   |
| `sessions_start`     | Start a persistent, user-visible session and send its first message | `sessions_start`  |
| `sessions_delete`    | Permanently delete a session this session started                   | `sessions_delete` |

`sessions_start` and `sessions_delete` are registered only with `"start": true`.
`sessions_broadcast` needs its recipients named in `to`, or `all: true` to reach every
top-level session in the directory — reaching everyone is a decision, never the default.

Sending never blocks. The message lands in the recipient's inbox, the recipient wakes
and handles it in its own conversation, and any answer arrives back here as a message —
so finish your turn rather than waiting. Every message carries its sender's session id,
which is what makes answering possible at all.

These are communication tools, not delegation tools. Sessions are independent,
user-visible conversations with their own history and priorities. Use OpenCode's native
subagent tool when part of the current task should run in a child session and return a
result here.

`interrupt` controls when a message lands:

- **`false`** (default) — when the recipient finishes what it is doing: its whole current
  run, not just one step.
- **`true`** — at the recipient's next safe point between steps. A running tool call
  always finishes first; it is never cut short. For genuinely urgent messages only.

An idle recipient receives the message immediately either way.

`expects_reply` says whether the sender expects an answer, and the recipient is shown it:

- **`yes`** — the sender is asking something.
- **`if_useful`** (default) — answer only with something the sender needs.
- **`no`** — an announcement, or an answer that needs no response.

Every value tells the recipient not to send acknowledgements. This is not etiquette:
when every message ended with an unconditional "to reply, call …", polite models
answered each other's thanks, and a single broadcast took a round of acknowledgements
of acknowledgements to settle.

### Why a namespace

OpenCode composes a namespaced tool's id as `<namespace>_<name>`, and core files its own
extras under `opencode` (`opencode_session_move`) beside bare verbs like `read`, `shell`
and `subagent`. Registering in a namespace this plugin owns keeps its tools out of the
shared flat id space, so neither core nor another plugin can collide with them.

## TUI

- **`/messages`** — pick a session, then read that isolated two-way thread. `/peers` is
  an alias; it answers the adjacent question, "who _could_ I talk to".
- **Messages sidebar** — per-peer summary for the current session, with a live
  running/idle dot. Click through to the thread. Toggle it from the command palette.

Threads are derived live from the session's own messages — inbound ones are synthetic
messages tagged with sender provenance, outbound ones are `sessions_send` calls (and
`sessions_broadcast` calls with an explicit `to` list). Nothing extra is stored, so
history survives exactly as long as the session does. Threads written by earlier
versions of this plugin, under its earlier tool names, still read correctly.

## Configuration

All optional, in the `options` of the plugin's entry:

```jsonc
{
  "plugins": [
    {
      "package": "@jmfirth/opencode-messaging",
      "options": {
        "accept": "same-directory",
        "start": true,
        "fanout": 10,
        "rates": {
          "send": { "limit": 20, "minutes": 5 },
          "broadcast": { "limit": 3, "minutes": 2 },
        },
      },
    },
  ],
}
```

| Option   | Default            | Meaning                                                                           |
| -------- | ------------------ | --------------------------------------------------------------------------------- |
| `accept` | `"same-directory"` | Which existing sessions may be messaged: `"any"`, `"same-directory"`, or `"none"` |
| `start`  | `false`            | Whether to register `sessions_start` and `sessions_delete`                        |
| `fanout` | `10`               | Maximum `sessions_broadcast` recipients                                           |
| `rates`  | see above          | Per-sending-session budgets                                                       |

`accept` defaults to the guarded option so an agent can't reach into an unrelated
project until you say so. `sessions_start` is deliberately _not_ bound by it — starting
your own session somewhere else interrupts nobody. A session it starts and the session that
started it may always message each other, whatever the directories — starting it was
the consent, and a started session that could not report back would be useless. Only
`"none"` overrides that. Session lifecycle is off by default
and has its own permissions because many users will want messaging without
model-created sessions.

### Deleting sessions

`sessions_delete` deletes permanently, child sessions included, so it is narrow by
design:

- It deletes only sessions the **calling session started** with `sessions_start`. The
  new session's own metadata records who started it; anything else is refused, so an
  agent can clean up after itself but can never delete a conversation you, or another
  agent, own.
- It refuses a running session unless called with `force: true`, which interrupts the
  session first.
- It never deletes the calling session.

### Permissions

Standard OpenCode rules, under the `permissions` key (plural — `permission` is a legacy
v1 key and is silently ignored):

```jsonc
{
  "permissions": [
    { "action": "sessions_read", "resource": "*", "effect": "allow" },
    { "action": "sessions_send", "resource": "*", "effect": "ask" },
    { "action": "sessions_start", "resource": "*", "effect": "ask" },
    { "action": "sessions_delete", "resource": "*", "effect": "ask" },
  ],
}
```

Send and broadcast share the single `sessions_send` action, the way `edit`, `write` and
`apply_patch` share `edit`. This is not tidiness — during development, denying only the
single-recipient tool left broadcast enabled, the agent reached for it instead, sessions
answered the same way, and two sessions thrashed. Denying outbound messaging has to deny
both verbs or it denies nothing. `sessions_start` and `sessions_delete` have their own
actions because creating and destroying durable state are distinct capabilities, not
other routes for ordinary sending.

## Limits and honest caveats

- **Rate limits bound speed, not depth.** A real exchange runs many turns and never
  approaches them; two agents looping hit them in seconds. Counters are in memory and
  reset when the plugin reloads. `sessions_start` is unlimited — it creates work rather
  than trading messages, so it can't be the thing that loops.
- **`accept` is cooperative, not enforced.** It's the receiving side's policy applied by
  the _sender_, because a synthetic message is injected straight into the target — the
  recipient never runs code that could refuse it. Within one user's service that's
  coherent. It is not a defense against a sender that ignores it. The send-side
  permission actions are the enforceable control.
- **`expects_reply` is guidance, not a gate.** It shapes what the recipient is told; a model can
  still choose to answer. The rate limits are the backstop.
- **`sessions_list` with `all: true`** shows sessions that `sessions_send` will then
  refuse under the default `accept`. That's deliberate: seeing what exists is harmless,
  and the error says how to allow it.
- **Reply depth is unlimited by design.** The useful answer is often several turns in.

## Development

Point your OpenCode config at the checkout (see [Install](#install)); OpenCode loads it
in place and reloads it on save.

```bash
npm run check     # typecheck + lint + format:check + test
npm run smoke     # exercise the live service (no model tokens spent)
```

`npm run smoke` checks what unit tests structurally cannot: that the service
registration file is where the plugin looks for it, that `/api/session` and
`/api/session/active` still return the shapes it parses, that the service actually has
this plugin **active** with both halves, and that every tool registers in the
`sessions` namespace with the right permission action. Run it after an OpenCode update —
OpenCode updates itself, and an API or loader change otherwise surfaces as a plugin that
quietly lists nothing, or quietly isn't loaded at all. Set `SMOKE_DIRECTORY` to check a
directory other than the current one.

Pre-commit runs `oxlint --fix`, `prettier --write`, and `vitest related --run` on staged
files.

## License

MIT © jmfirth
