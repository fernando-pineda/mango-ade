import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Dialog } from "@/components/ui/dialog"

import { BotForm } from "./bot-dialog"
import { DEFAULT_INITIAL_INSTRUCTIONS, DEFAULT_TURN_REMINDER } from "./defaults"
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
  it("prefills editable default initial instructions and turn reminder when creating a bot", () => {
    const html = renderToStaticMarkup(
      <Dialog open>
        <BotForm editing={null} place="host" providers={READY_PROVIDERS} onSaved={noop} />
      </Dialog>,
    )

    expect(html).toContain("Create bot")
    expect(html).toContain("Initial instructions")
    expect(html).toContain("Turn reminder")
    expect(html).toContain('name="instructions"')
    expect(html).toContain('name="turn_reminder"')
    expect(html).toContain("composio_list")
    expect(html).toContain("composio_execute")
    expect(html).toContain("create_agent")
    expect(html).toContain("prompt_agent")
    expect(html).toContain("mango report")
    expect(html).toContain("message_bot")
    expect(html).toContain("user&#x27;s explicit instructions take priority over this preference.")
    expect(html).not.toContain("Reset to default")
  })

  it("preserves custom instructions and turn reminder when editing a bot", () => {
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
        turn_reminder: "Always verify release tags before replying.",
      },
    }

    const html = renderToStaticMarkup(
      <Dialog open>
        <BotForm editing={existing} place="host" providers={READY_PROVIDERS} onSaved={noop} />
      </Dialog>,
    )

    expect(html).toContain("ReleaseBot")
    expect(html).toContain("Manage release checklists and delegate builds to agents.")
    expect(html).toContain("Always verify release tags before replying.")
    expect(html).toContain("Reset to default")
  })

  it("shows fallback helper text and reset action when editing a bot with blank fields", () => {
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
        turn_reminder: "",
      },
    }

    const html = renderToStaticMarkup(
      <Dialog open>
        <BotForm editing={legacy} place="host" providers={READY_PROVIDERS} onSaved={noop} />
      </Dialog>,
    )

    expect(html).toContain("LegacyBot")
    expect(html).toContain("Leave blank to use the built-in default.")
    expect(html).toContain("Reset to default")
    expect(DEFAULT_INITIAL_INSTRUCTIONS).toContain("Automated tasks")
    expect(DEFAULT_TURN_REMINDER).toContain(
      "If the owner explicitly instructs you to do something directly, do it directly — the user's explicit instructions take priority over this preference.",
    )
  })
})
