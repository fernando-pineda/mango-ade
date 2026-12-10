import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { avatarToIndicatorState, BotAvatar, BotStatusAvatar, type AvatarState } from "./bot-avatar"

const AVATAR = { shape: "slender", color: "#ff9d4a" }

describe("BotAvatar", () => {
  it("draws a sized, decorative canvas", () => {
    const html = renderToStaticMarkup(<BotAvatar avatar={AVATAR} size={48} />)

    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain("<canvas")
    expect(html).toContain("width:48px;height:48px")
  })

  it.each(["controller", "mug", "circle", ""])("never renders blank for the legacy shape %j", (shape) => {
    expect(renderToStaticMarkup(<BotAvatar avatar={{ shape, color: "#ff6a1a" }} size={32} />)).toContain("<canvas")
  })

  it("never renders blank for an unreadable color", () => {
    expect(renderToStaticMarkup(<BotAvatar avatar={{ shape: "cat", color: "pink" }} size={32} />)).toContain("<canvas")
  })
})

describe("BotStatusAvatar", () => {
  it.each(["working", "thinking"] as const)("rings the avatar while %s", (state) => {
    const html = renderToStaticMarkup(<BotStatusAvatar avatar={AVATAR} size={24} state={state} />)

    expect(html).toContain("data-bot-working-ring")
    expect(html).toContain(`data-bot-avatar-state="${state}"`)
  })

  it.each(["idle", "waiting", "blocked", "done"] as const)("does not ring the avatar while %s", (state) => {
    expect(renderToStaticMarkup(<BotStatusAvatar avatar={AVATAR} size={24} state={state} />)).not.toContain("data-bot-working-ring")
  })
})

describe("avatarToIndicatorState", () => {
  it.each<[AvatarState, string]>([
    ["idle", "idle"],
    ["thinking", "working"],
    ["working", "working"],
    ["waiting", "waiting"],
    ["blocked", "waiting"],
    ["done", "done"],
  ])("maps %s to %s", (state, indicator) => {
    expect(avatarToIndicatorState(state)).toBe(indicator)
  })
})
