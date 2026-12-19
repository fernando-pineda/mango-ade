import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import type { ListedBot } from "./ipc"
import { GroupMembersField, groupMembersFrom, setMemberSwitch, toggleMember } from "./organization-dialogs"

function listed(id: number, name: string): ListedBot {
  return {
    bot: {
      id,
      spec: { name, avatar: { shape: "circle", color: "#22c55e" }, provider: "demo", model: null, effort: null, soul: "", instructions: "", extra_args: "" },
    },
    replying: false,
  }
}

describe("group settings members", () => {
  it("adds members once, removes them and flips each switch only for that agent", () => {
    const added = toggleMember(toggleMember([], 1, true), 2, true)
    expect(toggleMember(added, 1, true)).toEqual(added)
    expect(setMemberSwitch(added, 2, "reply_without_mention", true)).toEqual([
      { bot: 1, reply_without_mention: false },
      { bot: 2, reply_without_mention: true },
    ])
    expect(setMemberSwitch(setMemberSwitch(added, 1, "supervise_agents", true), 1, "reply_without_mention", true)).toEqual([
      { bot: 1, reply_without_mention: true, supervise_agents: true },
      { bot: 2, reply_without_mention: false },
    ])
    expect(toggleMember(added, 1, false)).toEqual([{ bot: 2, reply_without_mention: false }])
  })

  it("keeps saved members that still exist", () => {
    const group = { id: 1, spec: { name: "Ops", members: [{ bot: 2, reply_without_mention: true }, { bot: 9, reply_without_mention: false }] }, folder: null }
    expect(groupMembersFrom(group, [listed(1, "Ada"), listed(2, "Bob")])).toEqual([{ bot: 2, reply_without_mention: true }])
    expect(groupMembersFrom(null, [listed(1, "Ada")])).toEqual([])
  })

  it("lists every agent with a member checkbox and reply and supervise switches that only members can turn on", () => {
    const html = renderToStaticMarkup(
      <GroupMembersField bots={[listed(1, "Ada"), listed(2, "Bob")]} members={[{ bot: 2, reply_without_mention: true, supervise_agents: true }]} onChange={() => {}} />,
    )
    expect(html).toContain('data-group-member="1"')
    expect(html).toContain('data-group-member="2"')
    expect(html.match(/Reply without @mention/g)).toHaveLength(2)
    expect(html).toContain('aria-label="Add Ada"')
    expect(html).toContain('aria-label="Bob replies without @mention"')
    expect(html.match(/Supervise agents/g)).toHaveLength(2)
    expect(html).toContain('aria-label="Bob supervises agents"')
    expect(html).not.toMatch(/\bbot\b/i)
    const ada = html.slice(html.indexOf('data-group-member="1"'), html.indexOf('data-group-member="2"'))
    const bob = html.slice(html.indexOf('data-group-member="2"'))
    expect(ada).toContain("disabled")
    expect(bob.match(/data-selected="true"/g)).toHaveLength(4)
    expect(ada).not.toContain('data-selected="true"')
  })
})
