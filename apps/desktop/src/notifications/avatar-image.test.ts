import { describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  renderAvatarPng: vi.fn<(config: unknown, size: number) => string | null>(),
}))

vi.mock("@/components/application/agent-avatar/agent-avatar", () => ({
  renderAvatarPng: mocks.renderAvatarPng,
}))

import { avatarPng } from "./avatar-image"

describe("avatarPng", () => {
  it("renders the agent's still, centered paper avatar and returns the bare base64 PNG", () => {
    mocks.renderAvatarPng.mockReturnValue("data:image/png;base64,iVBORw0KGgo=")

    expect(avatarPng({ shape: "heart", color: "#7fa2f5" })).toBe("iVBORw0KGgo=")
    expect(mocks.renderAvatarPng).toHaveBeenCalledWith(
      expect.objectContaining({ family: "fold", foldShape: "heart", eyes: "happy", motion: 0, lookAt: "center" }),
      128,
    )
  })

  it("returns null when the avatar cannot be rendered as a PNG", () => {
    mocks.renderAvatarPng.mockReturnValue(null)
    expect(avatarPng({ shape: "star", color: "#f59595" })).toBeNull()

    mocks.renderAvatarPng.mockReturnValue("data:,")
    expect(avatarPng({ shape: "star", color: "#f59595" })).toBeNull()
  })
})
