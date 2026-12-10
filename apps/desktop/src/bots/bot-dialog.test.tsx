import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { BotForm, botSpecFromForm, providerReason, type BotFormFields } from "./bot-dialog"
import type { Bot, Provider } from "./ipc"

const READY_PROVIDERS: readonly Provider[] = [
  {
    id: "demo",
    label: "Demo Provider",
    status: { state: "ready" },
    efforts: [
      { id: "low", name: "Low" },
      { id: "high", name: "High" },
    ],
  },
]

const noop = () => {}

function render(editing: Bot | null) {
  return renderToStaticMarkup(
    <BotForm editing={editing} place="host" providers={READY_PROVIDERS} onSaved={noop} />,
  )
}

function bot(spec: Partial<Bot["spec"]> = {}): Bot {
  return {
    id: 4,
    spec: {
      name: "ReleaseBot",
      avatar: { shape: "mug", color: "#ff6a1a" },
      provider: "demo",
      effort: "high",
      soul: "Direct and calm.",
      instructions: "Manage release checklists and delegate builds to agents.",
      extra_args: "",
      ...spec,
    },
  }
}

const FIELDS: BotFormFields = {
  name: "  Pip  ",
  shape: "mug",
  color: "#ff6a1a",
  provider: "demo",
  effort: null,
  soul: "Cheerful.",
  workspace: "",
  extraArgs: "",
}

function textarea(html: string, name: string) {
  return html.match(new RegExp(`<textarea[^>]*name="${name}"[^>]*>([^<]*)</textarea>`))
}

function input(html: string, name: string) {
  return html.split("<").find((part) => part.startsWith("input") && part.includes(`name="${name}"`))
}

describe("BotForm", () => {
  it("offers the name, look, provider, effort, project folder, soul and additional parameters", () => {
    const html = render(null)

    expect(html).toContain("Create agent")
    for (const label of ["Name", "Provider", "Effort", "Project folder", "Soul", "Additional parameters"]) {
      expect(html).toContain(label)
    }
    expect(html).toContain('data-bot-field="effort"')
    for (const removed of ["Model", "Instructions", "Memory", "Trust worker folders", "Prompts this bot may answer", "Turn reminder"]) {
      expect(html).not.toContain(removed)
    }
    for (const field of ["effort", "instructions", "memory", "turn_reminder"]) {
      expect(html).not.toContain(`name="${field}"`)
    }
    expect(html).not.toContain("data-bot-field=\"trust_worker_dirs\"")
    expect(html).not.toContain("data-bot-field=\"answer_prompts")
    expect(html).not.toContain('role="switch"')
  })

  it("offers the nine BoardUI silhouettes and palette colors, nothing the daemon does not store", () => {
    const html = render(null)

    expect(html.match(/role="radio"/g)).toHaveLength(18)
    for (const shape of ["Slender", "Pocket", "Petal", "Flower", "Star", "Heart", "Cloud", "Diamond", "Shield"]) {
      expect(html).toContain(`aria-label="${shape}"`)
    }
    for (const color of ["Blue", "Teal", "Violet", "Pink", "Red", "Orange", "Cyan", "Lime", "Green"]) {
      expect(html).toContain(`aria-label="${color}"`)
    }
    for (const absent of ["Voice", "Language", "Emotion", "Speed"]) expect(html).not.toContain(absent)
  })

  it("starts new agents on the default silhouette and color", () => {
    const html = render(null)

    expect(html).toContain('aria-checked="true" aria-label="Slender"')
    expect(html).toContain('aria-checked="true" aria-label="Orange"')
  })

  it("selects the silhouette a legacy shape maps to and keeps its stored color", () => {
    const html = render(bot({ avatar: { shape: "mug", color: "#ff6a1a" } }))

    expect(html).toContain('aria-checked="true" aria-label="Cloud"')
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1)
  })

  it("shows the stored additional parameters when editing and an empty field otherwise", () => {
    expect(input(render(null), "extra_args")).toContain('value=""')
    const edited = render(bot({ extra_args: "--model glm-5 --settings './glm config.json'" }))
    expect(input(edited, "extra_args")).toContain(
      'value="--model glm-5 --settings &#x27;./glm config.json&#x27;"',
    )
    expect(input(render(bot({ extra_args: "" })), "extra_args")).toContain('value=""')
  })

  it("keeps the instructions of an existing bot out of the form", () => {
    const html = render(bot())

    expect(html).toContain("ReleaseBot")
    expect(html).not.toContain("Manage release checklists and delegate builds to agents.")
    expect(textarea(html, "instructions")).toBeNull()
  })

  it("offers a project folder that starts empty and can be cleared once set", () => {
    const created = render(null)
    expect(created).toContain("Project folder")
    expect(created).toContain("No project folder")
    expect(created).not.toContain("Clear")

    const edited = render(bot({ workspace: "/srv/repos/mango" }))
    expect(edited).toContain('data-directory="/srv/repos/mango"')
    expect(edited).toContain("Clear")
  })
})

describe("botSpecFromForm", () => {
  it("sends the trimmed additional parameters with the rest of the spec", () => {
    const spec = botSpecFromForm(null, { ...FIELDS, extraArgs: '  --model glm-5 --append "two words"  ' })

    expect(spec).toEqual({
      name: "Pip",
      avatar: { shape: "mug", color: "#ff6a1a" },
      provider: "demo",
      effort: null,
      soul: "Cheerful.",
      instructions: "",
      workspace: null,
      extra_args: '--model glm-5 --append "two words"',
    })
  })

  it("sends empty additional parameters when the field is blank", () => {
    expect(botSpecFromForm(null, { ...FIELDS, extraArgs: "   " }).extra_args).toBe("")
  })

  it("keeps the stored instructions of an edited bot and saves the chosen effort and parameters", () => {
    const existing = bot({ extra_args: "--model old" })
    const spec = botSpecFromForm(existing, { ...FIELDS, effort: "low", extraArgs: "--model glm-5", workspace: "/srv/repos/mango" })

    expect(spec.instructions).toBe("Manage release checklists and delegate builds to agents.")
    expect(spec.effort).toBe("low")
    expect(spec.extra_args).toBe("--model glm-5")
    expect(spec.workspace).toBe("/srv/repos/mango")
  })

  it("saves the provider default effort as null", () => {
    expect(botSpecFromForm(bot(), { ...FIELDS, provider: "other" }).effort).toBeNull()
  })
})

describe("provider choices", () => {
  it("hides the effort selector when the provider advertises no efforts", () => {
    const html = renderToStaticMarkup(
      <BotForm editing={null} place="host" providers={[{ id: "plain", label: "Plain", status: { state: "ready" }, efforts: [] }]} onSaved={noop} />,
    )
    expect(html).toContain("Provider")
    expect(html).not.toContain('data-bot-field="effort"')
  })

  it("explains why a provider cannot be picked", () => {
    expect(providerReason({ state: "ready" })).toBeNull()
    expect(providerReason({ state: "needs-login", logins: [{ name: "demo", description: "Sign in", command: ["demo", "login"] }] })).toBe(
      "Needs a login — see Settings",
    )
    expect(providerReason({ state: "not-found", command: "demo-acp", install: null })).toBe("Not installed")
    expect(providerReason({ state: "cannot-start", error: "boom" })).toBe("Cannot start")
  })
})
