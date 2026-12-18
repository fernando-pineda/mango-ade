import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({
  botGroupHistory: vi.fn(),
  clearBotGroup: vi.fn(),
  sendToBotGroup: vi.fn(),
  stopBotGroup: vi.fn(),
  subscribeBotGroup: vi.fn(),
  peerBots: vi.fn(() => new Promise(() => {})),
  botOrganization: vi.fn(),
  listBots: vi.fn(),
  botProviders: vi.fn(),
  checkBotProviders: vi.fn(),
  deleteBot: vi.fn(),
  setBotProviderEnabled: vi.fn(),
}))

import { peerAgentsStore } from "./agent-mention-input"
import { EMPTY_GROUP_CHAT } from "./group-chat-store"
import { groupMembers, groupSubtitle, GroupTranscript } from "./group-view"
import type { ListedBot } from "./ipc"

const ADA = { id: 1, name: "Ada", avatar: { shape: "circle", color: "#22c55e" } }
const BOB = { id: 2, name: "Bob", avatar: { shape: "star", color: "#f97316" } }

describe("group transcript", () => {
  it("shows each agent reply with its avatar and name, mention chips in user and agent text, notices and live replies", () => {
    peerAgentsStore.set(new Map([["host", [{ place: "studio", bot: 2, name: "Bob", replying: false, local: true, avatar: BOB.avatar }]]]))
    const html = renderToStaticMarkup(
      <GroupTranscript
        chat={{
          ...EMPTY_GROUP_CHAT,
          loading: false,
          replying: [2],
          live: new Map([[2, [{ type: "text", text: "Looking now" }]]]),
          messages: [
            { id: 1, role: "user", parts: [{ type: "text", text: "[@Ada](agent:studio:1) plan it" }], sentAtMs: 1 },
            {
              id: 2,
              role: "assistant",
              parts: [{ type: "text", text: "Done. [@Bob](agent:studio:2) please review" }],
              sentAtMs: 2,
              member: { botId: 1, name: "Ada", avatar: ADA.avatar },
            },
            { id: 3, role: "system", kind: "notice", parts: [{ type: "text", text: "Agents stopped after 8 replies to each other in a row." }], sentAtMs: 3 },
          ],
        }}
        group={4}
        members={[ADA, BOB]}
        name="Launch"
        place="host"
      />,
    )
    expect(html).toContain('data-group-reply="1"')
    expect(html).toContain('data-agent-mention="studio:1"')
    expect(html).toContain('data-agent-mention="studio:2"')
    expect(html).not.toContain("](agent:")
    expect(html).toContain('data-chat-notice="notice"')
    expect(html).toContain('data-group-live="2"')
    expect(html).toContain("Looking now")
    expect(html.indexOf('data-group-reply="1"')).toBeLessThan(html.indexOf('data-group-live="2"'))
  })

  it("invites the owner to mention an agent when the chat is empty", () => {
    const html = renderToStaticMarkup(<GroupTranscript chat={{ ...EMPTY_GROUP_CHAT, loading: false }} group={4} members={[ADA]} name="Launch" place="host" />)
    expect(html).toContain("Say hi to Launch")
    expect(html).toContain("Type @ to mention an agent")
  })

  it("names members from the agent list and counts them", () => {
    const bots: ListedBot[] = [1, 2].map((id) => ({
      bot: { id, spec: { name: id === 1 ? "Ada" : "Bob", avatar: ADA.avatar, provider: "demo", model: null, effort: null, soul: "", instructions: "", extra_args: "" } },
      replying: false,
    }))
    const members = groupMembers({ group: { id: 4, spec: { name: "Launch", members: [{ bot: 2, reply_without_mention: false }, { bot: 7, reply_without_mention: false }] }, folder: null }, replying: [] }, bots)
    expect(members.map((member) => member.name)).toEqual(["Bob"])
    expect(groupSubtitle(members)).toBe("1 agent")
    expect(groupSubtitle([ADA, BOB])).toBe("2 agents")
  })
})
