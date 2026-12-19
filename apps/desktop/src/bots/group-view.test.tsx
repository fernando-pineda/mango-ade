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
import { groupMembers, groupSubtitle, GroupTranscript, GroupWorkingIndicator, useGroupActions } from "./group-view"
import { sendToBotGroup, type ListedBot, type PartDto } from "./ipc"
import { getReplyTarget, setReplyTarget } from "./reply"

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

  it("frames every message as a bubble with its time, date dividers per day, a quoted reply and a reply button", () => {
    const now = Date.now()
    const day = 86_400_000
    const html = renderToStaticMarkup(
      <GroupTranscript
        chat={{
          ...EMPTY_GROUP_CHAT,
          loading: false,
          messages: [
            { id: 1, role: "user", parts: [{ type: "text", text: "plan it" }], sentAtMs: now - 3 * day },
            { id: 2, role: "assistant", parts: [{ type: "text", text: "On it" }], sentAtMs: now - 3 * day + 60_000, member: { botId: 1, name: "Ada", avatar: ADA.avatar } },
            {
              id: 3,
              role: "user",
              parts: [{ type: "reply", messageId: 2, author: "Ada", bot: 1, excerpt: "On it" }, { type: "text", text: "thanks" }],
              sentAtMs: now,
            },
          ],
        }}
        group={4}
        members={[ADA, BOB]}
        name="Launch"
        place="host"
      />,
    )
    expect(html.match(/data-date-divider/g)).toHaveLength(2)
    expect(html).toContain("Today")
    expect(html.match(/data-bubble="user"/g)).toHaveLength(2)
    expect(html).toContain('data-bubble="assistant"')
    expect(html.match(/<time /g)).toHaveLength(3)
    expect(html).toContain('data-quoted-reply="2"')
    expect(html.match(/aria-label="Reply"/g)).toHaveLength(3)
    expect(html).toContain('data-message-id="3"')
    expect(html.indexOf("Ada</span>")).toBeLessThan(html.indexOf("On it"))
  })

  it("sends the picked reply with the message and keeps it when sending fails", async () => {
    const reply = { messageId: 2, author: "Ada", bot: 1, excerpt: "On it" }
    const actions = useGroupActions("host", 4, () => {})
    vi.mocked(sendToBotGroup).mockResolvedValueOnce(undefined)
    setReplyTarget("group:host:4", reply)
    await actions.submit({ text: "thanks", files: [] })
    expect(sendToBotGroup).toHaveBeenLastCalledWith("host", 4, "thanks", 2)
    expect(getReplyTarget("group:host:4")).toBeUndefined()
    vi.mocked(sendToBotGroup).mockRejectedValueOnce(new Error("offline"))
    setReplyTarget("group:host:4", reply)
    await actions.submit({ text: "again", files: [] })
    expect(getReplyTarget("group:host:4")).toEqual(reply)
    setReplyTarget("group:host:4", undefined)
  })

  it("renders no live bubble until an agent streams visible text, and then only that text", () => {
    const transcript = (parts: PartDto[]) =>
      renderToStaticMarkup(
        <GroupTranscript chat={{ ...EMPTY_GROUP_CHAT, loading: false, replying: [2], live: new Map([[2, parts]]) }} group={4} members={[ADA, BOB]} name="Launch" place="host" />,
      )
    const tool: PartDto = { type: "tool", call: 1, action: { name: "tool_call", tool: "bash", input: "{}" }, outcome: null }
    for (const parts of [[], [{ type: "reasoning", text: "Hmm" }], [tool], [{ type: "text", text: "  " }]] as PartDto[][]) {
      const html = transcript(parts)
      expect(html).not.toContain("data-group-live")
      expect(html).toContain('aria-busy="true"')
    }
    const html = transcript([{ type: "reasoning", text: "Hmm" }, tool, { type: "text", text: "Here you go" }])
    expect(html).toContain('data-group-live="2"')
    expect(html).toContain("Here you go")
    expect(html).not.toContain("Hmm")
    expect(html).not.toContain("Thought")
  })

  it("names the working agent above the composer, stacks up to three avatars and counts the rest", () => {
    const CAL = { id: 3, name: "Cal", avatar: ADA.avatar }
    const DEE = { id: 4, name: "Dee", avatar: BOB.avatar }
    const members = [ADA, BOB, CAL, DEE]
    const one = renderToStaticMarkup(<GroupWorkingIndicator members={members} replying={[2]} />)
    expect(one).toContain('data-group-working="1"')
    expect(one).toContain("Bob</span> is working...")
    expect(one.match(/data-bot-working-ring/g)).toHaveLength(1)
    const many = renderToStaticMarkup(<GroupWorkingIndicator members={members} replying={[1, 2, 3, 4]} />)
    expect(many).toContain("Ada</span> + 3 more are working...")
    expect(many.match(/data-bot-working-ring/g)).toHaveLength(3)
    expect(renderToStaticMarkup(<GroupWorkingIndicator members={members} replying={[]} />)).toBe("")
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
