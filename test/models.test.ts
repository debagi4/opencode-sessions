import { describe, expect, it } from "vitest"
import { chooseModel, type CatalogModel } from "../src/lib/models.ts"

const effort = (...ids: string[]) => ids.map((id) => ({ id }))
const catalog: CatalogModel[] = [
  { providerID: "openai", id: "gpt-6.2-sol", variants: effort("low", "medium", "high", "xhigh", "max") },
  { providerID: "openai", id: "gpt-6-luna", variants: effort("none", "low", "high") },
  { providerID: "opencode-go", id: "gpt-6-luna", variants: effort("none", "low", "high") },
  { providerID: "claude-agent", id: "opus", variants: effort("low", "high", "xhigh") },
  { providerID: "opencode", id: "big-pickle", variants: [] },
  { providerID: "openai", id: "retired", enabled: false, variants: effort("low") },
]

describe("chooseModel", () => {
  it("leaves the directory default alone when neither is given", () => {
    expect(chooseModel({ catalog })).toBeUndefined()
    expect(chooseModel({ model: " ", effort: "", catalog })).toBeUndefined()
  })

  it("resolves provider/id and a bare id unique to one provider", () => {
    expect(chooseModel({ model: "openai/gpt-6.2-sol", catalog })).toEqual({
      providerID: "openai",
      id: "gpt-6.2-sol",
    })
    expect(chooseModel({ model: "opus", catalog })).toEqual({ providerID: "claude-agent", id: "opus" })
  })

  it("applies effort from the input or a #suffix, as sessions_list shows it", () => {
    expect(chooseModel({ model: "opus", effort: "xhigh", catalog })).toEqual({
      providerID: "claude-agent",
      id: "opus",
      variant: "xhigh",
    })
    expect(chooseModel({ model: "opus#high", catalog })?.variant).toBe("high")
    expect(chooseModel({ model: "opus#high", effort: "high", catalog })?.variant).toBe("high")
    expect(() => chooseModel({ model: "opus#high", effort: "low", catalog })).toThrow(/give it once/)
  })

  it("treats effort 'default' as no variant", () => {
    expect(chooseModel({ model: "opus", effort: "default", catalog })).toEqual({
      providerID: "claude-agent",
      id: "opus",
    })
  })

  it("applies effort alone to the starting session's model", () => {
    const current = { providerID: "openai", id: "gpt-6.2-sol", variant: "low" }
    expect(chooseModel({ effort: "max", current, catalog })).toEqual({
      providerID: "openai",
      id: "gpt-6.2-sol",
      variant: "max",
    })
    expect(() => chooseModel({ effort: "max", catalog })).toThrow(/name a model too/)
  })

  it("refuses an effort the model does not offer, listing the ones it does", () => {
    expect(() => chooseModel({ model: "opus", effort: "max", catalog })).toThrow(
      /claude-agent\/opus has no effort "max" — choose one of: low, high, xhigh/,
    )
    expect(() => chooseModel({ model: "big-pickle", effort: "high", catalog })).toThrow(
      /has no effort levels/,
    )
  })

  it("refuses an ambiguous bare id, naming each provider's", () => {
    expect(() => chooseModel({ model: "gpt-6-luna", catalog })).toThrow(
      /more than one provider — name one of: openai\/gpt-6-luna, opencode-go\/gpt-6-luna/,
    )
    expect(chooseModel({ model: "opencode-go/gpt-6-luna", catalog })?.providerID).toBe("opencode-go")
    expect(chooseModel({ model: "opencode-go/gpt-6-luna#high", catalog })).toEqual({
      providerID: "opencode-go",
      id: "gpt-6-luna",
      variant: "high",
    })
  })

  it("refuses unknown and disabled models with what is available", () => {
    expect(() => chooseModel({ model: "sol", catalog })).toThrow(
      /no model "sol" — did you mean: openai\/gpt-6.2-sol/,
    )
    expect(() => chooseModel({ model: "nope", catalog })).toThrow(/available: openai\/gpt-6.2-sol, /)
    expect(() => chooseModel({ model: "openai/nope", catalog })).toThrow(/available:/)
    expect(() => chooseModel({ model: "retired", catalog })).toThrow(/openai\/retired is disabled/)
    expect(() => chooseModel({ model: "opus", catalog: [] })).toThrow(/lists no models/)
  })
})
