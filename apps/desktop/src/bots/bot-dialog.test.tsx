import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Dialog } from "@/components/ui/dialog"

import { BotForm } from "./bot-dialog"
import type { Bot, Provider } from "./ipc"

const READY_PROVIDERS: readonly Provider[] = [
  {
    id: "demo",
    label: "Demo Provider",
    restricted: true,
    status: { state: "ready" },
    efforts: [
      { id: "low", name: "Low" },
      { id: "high", name: "High" },
    ],
  },
]

const noop = () => {}

describe("BotForm", () => {
  it("starts with empty instructions and no turn reminder field when creating a bot", () => {
    const html = renderToStaticMarkup(
      <Dialog open>
        <BotForm editing={null} place="host" providers={READY_PROVIDERS} onSaved={noop} />
      </Dialog>,
    )

    expect(html).toContain("Create bot")
    expect(html).toContain("Instructions")
    expect(html).toContain('name="instructions"')
    expect(html).not.toContain("Turn reminder")
    expect(html).not.toContain('name="turn_reminder"')
    expect(html).not.toContain("Reset to default")
    expect(html).toContain("The bot always gets its built-in base prompt.")
    const textarea = html.match(/<textarea[^>]*name="instructions"[^>]*>([^<]*)<\/textarea>/)
    expect(textarea?.[1] ?? "").toBe("")
  })

  it("preserves custom instructions when editing a bot", () => {
    const existing: Bot = {
      id: 4,
      spec: {
        name: "ReleaseBot",
        avatar: { shape: "mug", color: "#ff6a1a" },
        provider: "demo",
        model: null,
        effort: "high",
        soul: "Direct and calm.",
        instructions: "Manage release checklists and delegate builds to agents.",
      },
    }

    const html = renderToStaticMarkup(
      <Dialog open>
        <BotForm editing={existing} place="host" providers={READY_PROVIDERS} onSaved={noop} />
      </Dialog>,
    )

    expect(html).toContain("ReleaseBot")
    expect(html).toContain("Manage release checklists and delegate builds to agents.")
    expect(html).not.toContain('name="turn_reminder"')
  })

  it("shows an empty instructions field when editing a bot with blank instructions", () => {
    const legacy: Bot = {
      id: 5,
      spec: {
        name: "LegacyBot",
        avatar: { shape: "circle", color: "#38bdf8" },
        provider: "demo",
        model: null,
        effort: null,
        soul: "",
        instructions: "",
      },
    }

    const html = renderToStaticMarkup(
      <Dialog open>
        <BotForm editing={legacy} place="host" providers={READY_PROVIDERS} onSaved={noop} />
      </Dialog>,
    )

    expect(html).toContain("LegacyBot")
    expect(html).toContain("Instructions")
    expect(html).not.toContain("Turn reminder")
    expect(html).not.toContain("Reset to default")
  })

  it("offers a project folder that starts empty and can be cleared once set", () => {
    const created = renderToStaticMarkup(
      <Dialog open>
        <BotForm editing={null} place="host" providers={READY_PROVIDERS} onSaved={noop} />
      </Dialog>,
    )
    expect(created).toContain("Project folder")
    expect(created).toContain("No project folder")
    expect(created).not.toContain("Clear")

    const pinned: Bot = {
      id: 6,
      spec: {
        name: "RepoBot",
        avatar: { shape: "mug", color: "#ff6a1a" },
        provider: "demo",
        model: null,
        effort: null,
        soul: "",
        instructions: "",
        workspace: "/srv/repos/mango",
      },
    }
    const edited = renderToStaticMarkup(
      <Dialog open>
        <BotForm editing={pinned} place="host" providers={READY_PROVIDERS} onSaved={noop} />
      </Dialog>,
    )
    expect(edited).toContain('data-directory="/srv/repos/mango"')
    expect(edited).toContain("Clear")
  })

  it("lets a new bot answer every worker prompt kind until the owner narrows it", () => {
    const field = (html: string, name: string) => {
      const tag = html.split("<").find((part) => part.includes(`data-bot-field="${name}"`))
      return tag?.includes('aria-checked="true"')
    }
    const created = renderToStaticMarkup(
      <Dialog open>
        <BotForm editing={null} place="host" providers={READY_PROVIDERS} onSaved={noop} />
      </Dialog>,
    )
    expect(field(created, "trust_worker_dirs")).toBe(false)
    for (const name of ["answer_prompts.trust", "answer_prompts.permission", "answer_prompts.login"]) {
      expect(field(created, name)).toBe(true)
    }

    const allowed: Bot = {
      id: 7,
      spec: {
        name: "Mango",
        avatar: { shape: "mug", color: "#ff6a1a" },
        provider: "demo",
        model: null,
        effort: null,
        soul: "",
        instructions: "",
        answer_prompts: ["trust"],
        trust_worker_dirs: true,
      },
    }
    const edited = renderToStaticMarkup(
      <Dialog open>
        <BotForm editing={allowed} place="host" providers={READY_PROVIDERS} onSaved={noop} />
      </Dialog>,
    )
    expect(field(edited, "trust_worker_dirs")).toBe(true)
    expect(field(edited, "answer_prompts.trust")).toBe(true)
    expect(field(edited, "answer_prompts.permission")).toBe(false)
    expect(field(edited, "answer_prompts.login")).toBe(false)
  })
})
