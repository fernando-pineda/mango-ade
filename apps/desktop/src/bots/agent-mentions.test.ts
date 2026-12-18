import { describe, expect, it } from "vitest"

import { toText } from "@/components/base/token-input/token-input"

import { agentMentionCodec, agentSuggestions, groupSuggestions, hasMentions, mentionAvatar, mentionLabels, mentionTarget, parseMentions, suggestionToken } from "./agent-mentions"
import type { PeerBot } from "./ipc"

function peer(place: string, bot: number, name: string, local: boolean, color = "#22c55e"): PeerBot {
  return { place, bot, name, replying: false, local, avatar: { shape: "star", color } }
}

describe("agent mention codec", () => {
  it("writes a picked agent as [@Name](agent:place:id) with the daemon's place name and bot id", () => {
    const value = agentMentionCodec.parse("hi ")
    const text = toText([...value, { type: "agent", value: mentionTarget("macbook", 3), label: "Mac" }, " para x cosa"], agentMentionCodec)
    expect(text).toBe("hi [@Mac](agent:macbook:3) para x cosa")
  })

  it("round-trips labels with brackets and leaves plain text that only looks like markup untouched", () => {
    const tricky = toText([{ type: "agent", value: "vps:1", label: "Ops [eu]" }], agentMentionCodec)
    expect(tricky).toBe("[@Ops \\[eu\\]](agent:vps:1)")
    expect(parseMentions(tricky)).toEqual([{ label: "Ops [eu]", target: "vps:1" }])
    const plain = "keep \\[@x] and [@docs](https://example.com) and [@](agent:vps:1) as typed"
    expect(toText(agentMentionCodec.parse(plain), agentMentionCodec)).toBe(plain)
    expect(parseMentions(plain)).toEqual([plain])
  })

  it("parses mentions between text, keeps them atomic tokens, and reads labels for previews", () => {
    const text = "ask [@Mac](agent:mac:3) and [@Ops](agent:vps:1)."
    expect(parseMentions(text)).toEqual(["ask ", { label: "Mac", target: "mac:3" }, " and ", { label: "Ops", target: "vps:1" }, "."])
    expect(agentMentionCodec.parse(text).filter((segment) => typeof segment !== "string")).toMatchObject([
      { type: "agent", value: "mac:3", label: "Mac" },
      { type: "agent", value: "vps:1", label: "Ops" },
    ])
    expect(mentionLabels(text)).toBe("ask @Mac and @Ops.")
    expect(hasMentions(text)).toBe(true)
    expect(hasMentions("no tags here")).toBe(false)
    expect(mentionLabels("no tags here")).toBe("no tags here")
  })
})

describe("agent suggestions", () => {
  const peers = [peer("mango-vps", 1, "Mac", true), peer("mango-vps", 2, "Ops", true), peer("macbook", 2, "Mac", false, "#f97316")]

  it("lists every agent the chat's daemon can reach except the current one, addressed by that daemon's place names", () => {
    const suggestions = agentSuggestions(peers, 2)
    expect(suggestions.map((item) => [item.id, item.label, item.description])).toEqual([
      ["mango-vps:1", "Mac", "mango-vps"],
      ["macbook:2", "Mac", "macbook"],
    ])
    expect(suggestions[1]?.avatar).toEqual({ shape: "star", color: "#f97316" })
  })

  it("keeps a remote agent that shares the current agent's id and omits the machine when there is only one", () => {
    expect(agentSuggestions(peers, 1).map((item) => item.id)).toEqual(["mango-vps:2", "macbook:2"])
    const one = agentSuggestions([peer("mac", 1, "Alpha", true), peer("mac", 2, "Beta", true)], 1)
    expect(one).toEqual([{ id: "mac:2", label: "Beta", avatar: { shape: "star", color: "#22c55e" } }])
  })

  it("finds the avatar of a mentioned agent by place and id, case-insensitively", () => {
    expect(mentionAvatar(peers, "MacBook:2")).toEqual({ shape: "star", color: "#f97316" })
    expect(mentionAvatar(peers, "macbook:9")).toBeNull()
    expect(mentionAvatar(undefined, "macbook:2")).toBeNull()
  })
})

describe("group mention suggestions", () => {
  it("offers only the group's members on this machine, in member order", () => {
    const peers = [peer("studio", 1, "Ada", true), peer("studio", 2, "Bob", true), peer("studio", 3, "Cy", true), peer("laptop", 2, "Bob", false)]
    expect(groupSuggestions(peers, [3, 1]).map((item) => [item.id, item.label])).toEqual([
      ["studio:3", "Cy"],
      ["studio:1", "Ada"],
    ])
    expect(groupSuggestions(peers, [9])).toEqual([])
  })
})

describe("group mentions", () => {
  const star = { shape: "star", color: "#22c55e" }

  it("parses [@Name](group:place:id) as a group mention next to agent mentions", () => {
    const text = "post to [@Launch](group:mac:4) and ask [@Mac](agent:mac:3)"
    expect(parseMentions(text)).toEqual(["post to ", { label: "Launch", target: "mac:4", kind: "group" }, " and ask ", { label: "Mac", target: "mac:3" }])
    expect(mentionLabels(text)).toBe("post to @Launch and ask @Mac")
    expect(hasMentions("[@Launch](group:mac:4)")).toBe(true)
  })

  it("writes a picked group as a group token and reads it back as an atomic token", () => {
    const text = toText([{ type: "group", value: "mac:4", label: "Launch [eu]" }], agentMentionCodec)
    expect(text).toBe("[@Launch \\[eu\\]](group:mac:4)")
    expect(agentMentionCodec.parse(text)).toMatchObject([{ type: "group", value: "mac:4", label: "Launch [eu]" }])
    expect(parseMentions("[@](group:mac:4) [@x](group:)")).toEqual(["[@](group:mac:4) [@x](group:)"])
  })

  it("suggests the groups of the place after the agents, each with its member avatars", () => {
    const peers = [peer("mac", 1, "Ada", true), peer("mac", 2, "Bob", true)]
    const suggestions = agentSuggestions(peers, 1, [{ place: "mac", id: 4, name: "Launch", avatars: [star, star] }])
    expect(suggestions.map((item) => [item.id, item.label, item.description, item.group?.length])).toEqual([
      ["mac:2", "Bob", undefined, undefined],
      ["group:mac:4", "Launch", "Group", 2],
    ])
    expect(suggestions.map(suggestionToken)).toEqual([
      { type: "agent", value: "mac:2", label: "Bob" },
      { type: "group", value: "mac:4", label: "Launch" },
    ])
  })

  it("keeps a group chat composer to the agents of that group", () => {
    const peers = [peer("mac", 1, "Ada", true), peer("mac", 2, "Bob", true)]
    expect(groupSuggestions(peers, [2]).map((item) => item.id)).toEqual(["mac:2"])
  })
})
