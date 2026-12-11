import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import type { AvatarConfig } from "@/components/application/agent-avatar/model"

import { BotAvatar } from "./bot-avatar"

vi.mock("@/components/application/agent-avatar/agent-avatar", () => ({
  AgentAvatar: ({ config }: { config: AvatarConfig }) => <canvas data-eyes={config.eyes} />,
}))

const WINKING = { shape: "slender", color: "#ff9d4a", eyes: "wink" }

describe("BotAvatar eyes", () => {
  it("shows the stored eyes while idle", () => {
    expect(renderToStaticMarkup(<BotAvatar avatar={WINKING} size={32} />)).toContain('data-eyes="wink"')
  })

  it("keeps the state eyes while working", () => {
    expect(renderToStaticMarkup(<BotAvatar avatar={WINKING} size={32} state="working" />)).toContain('data-eyes="focused"')
  })
})
