import { describe, expect, it } from "vitest"

import { EMPTY_CHAT, type BotChatState } from "@/bots/chat-store"
import type { ListedBot, MessageDto } from "@/bots/ipc"
import type { VoiceCall } from "@/bots/voice-store"
import type { PlaceSnapshot, Session } from "@/lib/ipc"

import fixture from "../../src-tauri/plugins/tauri-plugin-mango-car/fixtures/snapshot.json"
import { carSnapshot, type CarInput } from "./snapshot"

const NOW = 1797622677648

function listed(id: number, name: string, shape: string, color: string, replying = false): ListedBot {
  return {
    bot: { id, spec: { name, avatar: { shape, color }, provider: "claude", model: null, effort: null, soul: "", instructions: "", extra_args: "" } },
    replying,
    folder: null,
  }
}

function worker(id: number, ownerBot: number, state: Session["state"], statusText: string | null): Session {
  return { id, parent: null, name: `worker ${String(id)}`, cwd: "/srv", state, statusText, lastActivityMs: 0, program: "claude", running: true, mobileViewing: false, ownerBot }
}

function assistant(text: string, sentAtMs = 1): MessageDto {
  return { role: "assistant", parts: [{ type: "text", text }], sentAtMs }
}

function chat(...messages: MessageDto[]): BotChatState {
  return { ...EMPTY_CHAT, status: "idle", messages }
}

const QUESTION: MessageDto = {
  role: "assistant",
  parts: [{ type: "ui", component: { kind: "questionnaire", questions: [{ id: "q", question: "Which region?", select: "single", options: [{ value: "eu", label: "EU" }], other: false }] } }],
  sentAtMs: 5,
}

function studio(sessions: Session[]): PlaceSnapshot {
  return { place: "studio", label: "Studio", status: { kind: "connected", daemonVersion: "2.10.0", display: false }, sessions }
}

function input(): CarInput {
  const voice: VoiceCall = {
    place: "studio",
    bot: 7,
    phase: "live",
    micMuted: false,
    agentMuted: false,
    speaking: false,
    micLevel: 0,
    agentLevel: 0,
    heard: "",
    said: "",
    saidAfter: 0,
    fresh: false,
    sent: false,
    ownerLast: false,
    tool: null,
    error: null,
  }
  return {
    places: [
      studio([worker(1, 4, "waiting", "Approve the deploy to production"), worker(2, 9, "working", "Reads 12 sources")]),
      { place: "laptop", label: "Laptop", status: { kind: "unreachable", reason: "offline" }, sessions: [] },
    ],
    bots: new Map([
      [
        "studio",
        {
          bots: [listed(5, "Inbox", "heart", "#e88ad6"), listed(7, "Chief", "pocket", "#9b7cf2"), listed(9, "Research", "petal", "#5b9cf0", true), listed(4, "Launch", "cloud", "#7fd08a")],
          providers: null,
          error: null,
          providersError: null,
        },
      ],
      ["laptop", { bots: [listed(1, "Offline", "star", "#ffffff")], providers: null, error: null, providersError: null }],
    ]),
    organization: new Map([
      [
        "studio",
        {
          folders: [],
          groups: [
            {
              group: { id: 2, spec: { name: "Launch room", members: [4, 7, 9].map((bot) => ({ bot, reply_without_mention: false })) }, folder: null },
              replying: [4, 7],
            },
          ],
        },
      ],
    ]),
    pinned: ["studio:7", "studio:9"],
    activity: { "studio:7": 300, "studio:5": 200, "studio:4": 100 },
    seen: { "studio:7": 100, "studio:5": 200 },
    chats: new Map([
      ["studio:4", chat(assistant("Staging is green.\n\nI need your approval to ship v2.10 to production."))],
      ["studio:7", chat(assistant("Your morning brief is ready: 3 PRs waiting and one failing check."))],
    ]),
    voice,
  }
}

describe("carSnapshot", () => {
  it("matches the shared fixture the Rust model validates", () => {
    expect(carSnapshot(input(), NOW, () => "9:12")).toEqual(fixture)
  })

  it("only lists connected places", () => {
    const snapshot = carSnapshot(input(), NOW, () => "9:12")
    expect(snapshot.agents.map((agent) => agent.place)).not.toContain("laptop")
  })

  it("flags an open questionnaire until the owner answers it", () => {
    const base = input()
    const asked = carSnapshot({ ...base, places: [studio([])], chats: new Map([["studio:5", chat(QUESTION)]]) }, NOW, () => "9:12")
    expect(asked.agents[0]).toMatchObject({ bot: 5, section: "needsYou", status: "needsYou", subtitle: "Needs you · Question" })

    const answered = chat(QUESTION, { role: "user", parts: [{ type: "text", text: "EU" }], sentAtMs: 6 })
    const replied = carSnapshot({ ...base, places: [studio([])], chats: new Map([["studio:5", answered]]) }, NOW, () => "9:12")
    expect(replied.agents.find((agent) => agent.bot === 5)).toMatchObject({ section: "recent", status: "idle" })
  })

  it("has no voice and no agents without connected places", () => {
    expect(carSnapshot({ ...input(), places: [], voice: null }, NOW)).toEqual({ version: 1, updatedAtMs: NOW, agents: [], channels: [], voice: null })
  })
})
