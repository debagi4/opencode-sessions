/**
 * Choosing the model and effort level for a session `sessions_start` creates.
 *
 * OpenCode keys a model by provider and id (`openai/gpt-6.2-sol`) and stores
 * effort as the model's *variant*. Variants are per model: most are effort
 * levels (low … max), a few are other switches (`none`, `thinking`), and some
 * models have none at all. So every choice is checked against the catalog of
 * the directory the session will run in, and a bad one is refused with the
 * valid options rather than silently ignored.
 */

/** A model as `/api/model` lists it. */
export interface CatalogModel {
  readonly id: string
  readonly providerID: string
  readonly enabled?: boolean
  readonly variants?: ReadonlyArray<{ readonly id: string }>
}

/** What `session.create` takes as `model`. */
export interface ModelRef {
  readonly id: string
  readonly providerID: string
  readonly variant?: string
}

/** OpenCode's own spelling for "no variant chosen". */
const DEFAULT_VARIANT = "default"
const LISTED = 40

const key = (model: { readonly providerID: string; readonly id: string }) => `${model.providerID}/${model.id}`
const variants = (model: CatalogModel) => (model.variants ?? []).map((variant) => variant.id)

function listing(models: readonly CatalogModel[]) {
  const names = models.map(key)
  return names.length > LISTED
    ? `${names.slice(0, LISTED).join(", ")} (+${names.length - LISTED} more)`
    : names.join(", ")
}

/** `model` or `model#effort`, the form sessions_list shows. */
function split(spec: string) {
  const hash = spec.lastIndexOf("#")
  return hash < 0
    ? { name: spec.trim() }
    : { name: spec.slice(0, hash).trim(), variant: spec.slice(hash + 1).trim() }
}

function find(name: string, catalog: readonly CatalogModel[]): CatalogModel {
  const enabled = catalog.filter((model) => model.enabled !== false)
  if (!catalog.length)
    throw new Error("the opencode service lists no models for that directory, so none can be chosen")
  const [exact, ...others] = enabled.filter((model) => key(model) === name)
  if (exact && !others.length) return exact
  // A bare id, as sessions_list shows it, is fine when only one provider has it.
  const bare = enabled.filter((model) => model.id === name)
  if (bare.length === 1 && bare[0]) return bare[0]
  if (bare.length > 1)
    throw new Error(`model "${name}" is offered by more than one provider — name one of: ${listing(bare)}`)

  const disabled = catalog.find((model) => key(model) === name || model.id === name)
  if (disabled) throw new Error(`model ${key(disabled)} is disabled in that directory's configuration`)

  const needle = name.toLowerCase()
  const close = enabled.filter((model) => key(model).toLowerCase().includes(needle))
  throw new Error(
    close.length
      ? `no model "${name}" — did you mean: ${listing(close)}`
      : `no model "${name}" in that directory — available: ${listing(enabled)}`,
  )
}

function checkVariant(model: CatalogModel, variant: string | undefined) {
  if (variant === undefined || variant === DEFAULT_VARIANT) return undefined
  const offered = variants(model)
  if (!offered.length) throw new Error(`model ${key(model)} has no effort levels; leave effort unset`)
  if (!offered.includes(variant))
    throw new Error(`model ${key(model)} has no effort "${variant}" — choose one of: ${offered.join(", ")}`)
  return variant
}

/**
 * The model for a new session, or undefined to let OpenCode pick its default.
 *
 * - Neither given: undefined — the directory's configured default, unchanged.
 * - `model` given: that model, at `effort` (or a `#effort` suffix) if given.
 * - Only `effort` given: `current` (the starting session's model) at that effort,
 *   since "the same model, thinking harder" is what that asks for.
 */
export function chooseModel(input: {
  readonly model?: string
  readonly effort?: string
  readonly current?: { readonly id?: string; readonly providerID?: string }
  readonly catalog: readonly CatalogModel[]
}): ModelRef | undefined {
  const spec = input.model?.trim() ? split(input.model) : undefined
  const effort = input.effort?.trim() || undefined
  if (spec?.variant !== undefined && effort !== undefined && spec.variant !== effort)
    throw new Error(`model says effort "${spec.variant}" but effort says "${effort}" — give it once`)
  const variant = effort ?? (spec?.variant || undefined)

  if (spec?.name) {
    const model = find(spec.name, input.catalog)
    return { providerID: model.providerID, id: model.id, ...withVariant(checkVariant(model, variant)) }
  }
  if (variant === undefined) return undefined

  const current = input.current
  if (!current?.id || !current.providerID)
    throw new Error(
      "cannot tell which model this session runs, so effort alone cannot be applied — name a model too",
    )
  const model = find(`${current.providerID}/${current.id}`, input.catalog)
  return { providerID: model.providerID, id: model.id, ...withVariant(checkVariant(model, variant)) }
}

const withVariant = (variant: string | undefined) => (variant ? { variant } : {})
