import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { AVATAR_COLORS } from "./avatar-model"
import { BotForm, botSpecFromForm, providerReason, specChanged, type BotFormFields } from "./bot-dialog"
import type { Bot, Provider } from "./ipc"

const READY_PROVIDERS: readonly Provider[] = [
  {
    id: "demo",
    label: "Demo Provider",
    status: { state: "ready" },
    imageGeneration: false,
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
      model: "demo-large",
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
  eyes: "wink",
  provider: "demo",
  soul: "Cheerful.",
  workspace: "",
  extraArgs: "",
  orchestrate: true,
  notifications: true,
}

function textarea(html: string, name: string) {
  return html.match(new RegExp(`<textarea[^>]*name="${name}"[^>]*>([^<]*)</textarea>`))
}

function input(html: string, name: string) {
  return html.split("<").find((part) => part.startsWith("input") && part.includes(`name="${name}"`))
}

describe("BotForm", () => {
  it("offers the name, look, provider, project folder, soul and additional parameters, leaving model and effort to the composer", () => {
    const html = render(bot())

    for (const label of ["Name", "Provider", "Project folder", "Soul", "Additional parameters"]) {
      expect(html).toContain(label)
    }
    expect(html).not.toContain('data-bot-field="effort"')
    for (const removed of ["Effort", "Model", "Instructions", "Memory", "Trust worker folders", "Prompts this bot may answer", "Turn reminder"]) {
      expect(html).not.toContain(removed)
    }
    for (const field of ["effort", "instructions", "memory", "turn_reminder"]) {
      expect(html).not.toContain(`name="${field}"`)
    }
    expect(html).not.toContain("data-bot-field=\"trust_worker_dirs\"")
    expect(html).not.toContain("data-bot-field=\"answer_prompts")
    expect(html.match(/role="switch"/g)).toHaveLength(2)
    expect(html).toContain('data-bot-field="orchestrate"')
    expect(html).toContain('data-bot-field="notifications"')
  })

  it("offers the nine BoardUI silhouettes, palette colors and a custom color picker, nothing the daemon does not store", () => {
    const html = render(null)

    expect(html).toContain('data-agent-creator=""')
    expect(html.match(/role="option"/g)).toHaveLength(9)
    expect(html.match(/role="radio"/g)).toHaveLength(9)
    for (const shape of ["Slender", "Pocket", "Petal", "Flower", "Star", "Heart", "Cloud", "Diamond", "Shield"]) {
      expect(html).toContain(`aria-label="${shape} shape"`)
    }
    for (const color of ["Blue", "Teal", "Violet", "Pink", "Red", "Orange", "Cyan", "Lime", "Green"]) {
      expect(html).toContain(`aria-label="${color}"`)
    }
    expect(html).toContain('aria-label="Custom avatar color"')
    for (const absent of ["Voice", "Language", "Emotion", "Speed"]) expect(html).not.toContain(absent)
  })

  it("offers the sixteen eye expressions around the avatar and presses the stored one", () => {
    const html = render(bot({ avatar: { shape: "star", color: "#ff6a1a", eyes: "wink" } }))

    expect(html).toContain('aria-label="Avatar eyes"')
    expect(html.match(/data-eyes="/g)).toHaveLength(16)
    expect(html).toContain('aria-pressed="true" data-eyes="wink"')
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
  })

  it.each([undefined, null, "sparkly"])("presses the neutral eyes when the stored eyes are %j", (eyes) => {
    const html = render(bot({ avatar: { shape: "star", color: "#ff6a1a", eyes } }))

    expect(html).toContain('aria-pressed="true" data-eyes="neutral"')
  })

  it("starts new agents on the default silhouette and color", () => {
    const html = render(null)

    expect(html).toContain('aria-selected="true" aria-label="Slender shape"')
    expect(html).toContain('aria-checked="true" aria-label="Orange"')
    expect(html).not.toContain('data-custom-color="active"')
  })

  it("selects the silhouette a legacy shape maps to and keeps its stored custom color", () => {
    const html = render(bot({ avatar: { shape: "mug", color: "#ff6a1a" } }))

    expect(html).toContain('aria-selected="true" aria-label="Cloud shape"')
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1)
    expect(html).not.toContain('aria-checked="true"')
    expect(html).toContain('data-custom-color="active"')
    expect(html).toContain('aria-label="Custom avatar color #ff6a1a"')
  })

  it.each(["orange", "", "#abc"])("opens on the default color when the stored color %j is not a hex color", (color) => {
    const html = render(bot({ avatar: { shape: "star", color } }))

    expect(html).toContain('aria-checked="true" aria-label="Orange"')
    expect(html).not.toContain('data-custom-color="active"')
  })

  it("checks the preset swatch that matches a stored color in any letter case", () => {
    const html = render(bot({ avatar: { shape: "star", color: AVATAR_COLORS[0]?.color.toUpperCase() ?? "" } }))

    expect(html).toContain('aria-checked="true" aria-label="Blue"')
    expect(html).not.toContain('data-custom-color="active"')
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
      avatar: { shape: "mug", color: "#ff6a1a", eyes: "wink" },
      provider: "demo",
      model: null,
      effort: null,
      soul: "Cheerful.",
      instructions: "",
      workspace: null,
      extra_args: '--model glm-5 --append "two words"',
      orchestrate: true,
      notifications: true,
    })
  })

  it("sends empty additional parameters when the field is blank", () => {
    expect(botSpecFromForm(null, { ...FIELDS, extraArgs: "   " }).extra_args).toBe("")
  })

  it("keeps the stored instructions, model and effort of an edited bot and saves its parameters", () => {
    const existing = bot({ extra_args: "--model old" })
    const spec = botSpecFromForm(existing, { ...FIELDS, extraArgs: "--model glm-5", workspace: "/srv/repos/mango" })

    expect(spec.instructions).toBe("Manage release checklists and delegate builds to agents.")
    expect(spec.model).toBe("demo-large")
    expect(spec.effort).toBe("high")
    expect(spec.extra_args).toBe("--model glm-5")
    expect(spec.workspace).toBe("/srv/repos/mango")
  })

  it("drops the model and effort when the provider changes", () => {
    const spec = botSpecFromForm(bot(), { ...FIELDS, provider: "other" })
    expect(spec.model).toBeNull()
    expect(spec.effort).toBeNull()
  })
})

describe("orchestrate", () => {
  it("shows the Orchestrate workers switch, on for new and legacy agents and off when the agent works alone", () => {
    const fresh = render(null)
    expect(fresh).toContain("Orchestrate workers")
    expect(fresh).toContain("hands coding and implementation work to worker sessions")
    expect(input(fresh, "orchestrate")).toContain("checked")
    const solo = render(bot({ orchestrate: false }))
    expect(input(solo, "orchestrate")).not.toContain("checked")
    expect(solo).toContain("does every task directly itself")
    expect(botSpecFromForm(null, { ...FIELDS, orchestrate: false }).orchestrate).toBe(false)
    const legacy = { ...bot({ workspace: null }).spec, orchestrate: undefined }
    const fields = { name: legacy.name, shape: legacy.avatar.shape, color: legacy.avatar.color, eyes: "neutral", provider: legacy.provider, soul: legacy.soul, workspace: "", extraArgs: "", orchestrate: true, notifications: true }
    expect(specChanged(legacy, botSpecFromForm(bot({ workspace: null }), fields))).toBe(false)
    expect(specChanged(legacy, botSpecFromForm(bot({ workspace: null }), { ...fields, orchestrate: false }))).toBe(true)
  })
})

describe("notifications", () => {
  it("shows the Notifications switch, on for new and legacy agents and off when the agent is silenced", () => {
    const fresh = render(null)
    expect(fresh).toContain("Notifications")
    expect(fresh).toContain("desktop and push alert")
    expect(input(fresh, "notifications")).toContain("checked")
    const silenced = render(bot({ notifications: false }))
    expect(input(silenced, "notifications")).not.toContain("checked")
    expect(silenced).toContain("No desktop or push alerts")
    expect(botSpecFromForm(null, { ...FIELDS, notifications: false }).notifications).toBe(false)
    const legacy = { ...bot({ workspace: null }).spec, notifications: undefined }
    const fields = { ...FIELDS, name: legacy.name, shape: legacy.avatar.shape, color: legacy.avatar.color, eyes: "neutral", provider: legacy.provider, soul: legacy.soul }
    expect(specChanged(legacy, botSpecFromForm(bot({ workspace: null }), fields))).toBe(false)
    expect(specChanged(legacy, botSpecFromForm(bot({ workspace: null }), { ...fields, notifications: false }))).toBe(true)
  })
})

describe("specChanged", () => {
  it("ignores an untouched form and notices each edited field", () => {
    const saved = bot({ workspace: null }).spec
    const fields = { name: saved.name, shape: saved.avatar.shape, color: saved.avatar.color, eyes: "neutral", provider: saved.provider, soul: saved.soul, workspace: "", extraArgs: "", orchestrate: true, notifications: true }
    expect(specChanged(saved, botSpecFromForm(bot({ workspace: null }), fields))).toBe(false)
    expect(specChanged({ ...saved, workspace: undefined }, botSpecFromForm(bot(), fields))).toBe(false)
    expect(specChanged({ ...saved, avatar: { ...saved.avatar, eyes: null } }, botSpecFromForm(bot(), fields))).toBe(false)
    for (const edit of [{ name: "Other" }, { shape: "heart" }, { color: "#2f7d6b" }, { eyes: "happy" }, { provider: "other" }, { soul: "Loud." }, { workspace: "/srv" }, { extraArgs: "--x" }, { orchestrate: false }, { notifications: false }]) {
      expect(specChanged(saved, botSpecFromForm(bot(), { ...fields, ...edit }))).toBe(true)
    }
  })
})

describe("provider choices", () => {
  it("explains why a provider cannot be picked", () => {
    expect(providerReason({ state: "ready" })).toBeNull()
    expect(providerReason({ state: "needs-login", logins: [{ name: "demo", description: "Sign in", command: ["demo", "login"] }] })).toBe(
      "Needs a login — see Settings",
    )
    expect(providerReason({ state: "not-found", command: "demo-acp", install: null })).toBe("Not installed")
    expect(providerReason({ state: "cannot-start", error: "boom" })).toBe("Cannot start")
  })
})
