/** Small formatting helpers shared by the tool surfaces. */

/** Default truncation budget for a single quoted message. */
export const MESSAGE_CHARS = 1_200

/** Last path segment of a directory, or the input when it has none. */
export const basename = (directory: string) => directory.split("/").filter(Boolean).pop() ?? directory

/**
 * Coarse relative age. `now` is injectable so callers (and tests) can pin the
 * clock; it defaults to the wall clock, which is what the tools use.
 */
export function ago(time: number | undefined, now: number = Date.now()) {
  if (!time) return "?"
  const minutes = Math.floor((now - time) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`
  return `${Math.floor(minutes / 1440)}d ago`
}

/** Truncates with a visible count of what was dropped. */
export const clamp = (text: string, limit = MESSAGE_CHARS) =>
  text.length > limit ? `${text.slice(0, limit)}… (${text.length - limit} more chars)` : text

/**
 * The model a session runs, with its effort level when one is set, in the
 * `provider/model#variant` form OpenCode's own `--model` flag uses. OpenCode
 * stores effort as the model's variant; "default" means none was chosen.
 *
 * The provider is kept because the same model id can come from more than one
 * provider (openai/gpt-6-luna and opencode-go/gpt-6-luna): a label a model may
 * copy into sessions_start must name exactly one.
 */
export function model(
  ref: { readonly id?: string; readonly providerID?: string; readonly variant?: string } | undefined,
) {
  if (!ref?.id) return undefined
  const name = ref.providerID ? `${ref.providerID}/${ref.id}` : ref.id
  return ref.variant && ref.variant !== "default" ? `${name}#${ref.variant}` : name
}

/**
 * Where a session is and what is driving it: `directory · agent · provider/model#effort`.
 *
 * OpenCode records `agent` on a session only once one is explicitly selected,
 * so an absent agent means the default one — say so rather than printing "?".
 * The model is always recorded and is often the more useful half.
 */
export function where(session: {
  readonly agent?: string
  readonly model?: { readonly id?: string; readonly providerID?: string; readonly variant?: string }
  readonly location?: { readonly directory?: string }
}) {
  return [basename(session.location?.directory ?? ""), session.agent ?? "default agent", model(session.model)]
    .filter(Boolean)
    .join(" · ")
}
