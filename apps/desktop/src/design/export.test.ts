import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./ipc", () => ({ getAsset: vi.fn(), exportFramesPng: vi.fn() }))

import { exportFrames, exportName } from "./export"
import { sampleJourney } from "./fixture"
import * as ipc from "./ipc"
import { designStore, update } from "./store"

describe("PNG export", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    update(() => ({ place: "local", journey: sampleJourney(), notice: null, error: null }))
  })

  it("names files after the sanitized frame id and theme", () => {
    expect(exportName({ nodeId: "Welcome Screen/../x", theme: "dark" })).toBe("welcome-screen-x-dark")
    expect(exportName({ nodeId: "***", theme: "light" })).toBe("frame-light")
  })

  it("sends genuine PNG bytes of each selected frame to the native folder export", async () => {
    vi.mocked(ipc.getAsset).mockResolvedValue({ asset: { id: "a2", mime: "image/png", width: 1, height: 1, size: 8 }, bytes: btoa("\x89PNG\r\n\x1a\n") })
    vi.mocked(ipc.exportFramesPng).mockResolvedValue(["/home/me/shots/welcome-dark.png", "/home/me/shots/email-light.png"])
    await exportFrames(["welcome", "email", "method"], "dark")
    expect(ipc.getAsset).toHaveBeenCalledTimes(2)
    expect(ipc.exportFramesPng).toHaveBeenCalledWith([
      { name: "welcome-dark", data: btoa("\x89PNG\r\n\x1a\n") },
      { name: "email-light", data: btoa("\x89PNG\r\n\x1a\n") },
    ])
    expect(designStore.get().notice).toBe("Saved 2 PNGs to /home/me/shots")
  })

  it("does nothing visible when the folder picker is cancelled", async () => {
    vi.mocked(ipc.getAsset).mockResolvedValue({ asset: { id: "a1", mime: "image/png", width: 1, height: 1, size: 8 }, bytes: btoa("png") })
    vi.mocked(ipc.exportFramesPng).mockResolvedValue(null)
    await exportFrames(["welcome"], "light")
    expect(designStore.get().notice).toBeNull()
    expect(designStore.get().error).toBeNull()
    expect(designStore.get().busy).toBe(false)
  })
})
