import { beforeEach, describe, expect, it, vi } from "vitest"

const { openUrlMock, openPlaceFileMock, pathKindsMock, reportMock } = vi.hoisted(() => ({
  openUrlMock: vi.fn<(url: string) => Promise<void>>(),
  openPlaceFileMock: vi.fn<(place: string, path: string) => Promise<void>>(),
  pathKindsMock: vi.fn<(place: string, paths: string[]) => Promise<("file" | "directory" | "symlink" | "special" | null)[]>>(),
  reportMock: vi.fn(),
}))

vi.mock("@/lib/ipc", async (original) => ({
  ...(await original<typeof import("@/lib/ipc")>()),
  openUrl: openUrlMock,
  openPlaceFile: openPlaceFileMock,
  pathKinds: pathKindsMock,
}))
vi.mock("@/lib/report", () => ({ report: reportMock }))
vi.mock("@/dialogs/directory-field", () => ({ placeHome: () => Promise.resolve("/home/me") }))

const { activateTappedLink, openLink } = await import("./warm-terminals")

const KEY = "host:1"

describe("terminal link activation", () => {
  beforeEach(() => {
    openUrlMock.mockReset().mockResolvedValue(undefined)
    openPlaceFileMock.mockReset().mockResolvedValue(undefined)
    pathKindsMock.mockReset()
    reportMock.mockReset()
  })

  it("opens plain URLs and OSC 8 http links in the browser", () => {
    expect(activateTappedLink("host", KEY, { kind: "url", target: "https://example.com/a" }, false)).toBe(true)
    expect(activateTappedLink("host", KEY, { kind: "uri", target: "https://example.com/pr/42" }, true)).toBe(true)
    expect(openUrlMock.mock.calls).toEqual([["https://example.com/a"], ["https://example.com/pr/42"]])
    expect(openPlaceFileMock).not.toHaveBeenCalled()
  })

  it("opens an OSC 8 file link on the device, but not when only URLs are wanted", () => {
    expect(activateTappedLink("host", KEY, { kind: "uri", target: "file://box/srv/report%20q1.pdf" }, false)).toBe(true)
    expect(openPlaceFileMock).toHaveBeenCalledWith("host", "/srv/report q1.pdf")
    openPlaceFileMock.mockClear()
    expect(activateTappedLink("host", KEY, { kind: "uri", target: "file:///srv/a.pdf" }, true)).toBe(false)
    expect(activateTappedLink("host", KEY, { kind: "uri", target: "ssh://box" }, false)).toBe(false)
    expect(openPlaceFileMock).not.toHaveBeenCalled()
  })

  it("resolves a tapped path against the home folder and opens an existing file on the device", async () => {
    pathKindsMock.mockResolvedValue(["file"])
    expect(activateTappedLink("host", KEY, { kind: "path", target: "~/out/chart.png" }, false)).toBe(true)
    await vi.waitFor(() => {
      expect(openPlaceFileMock).toHaveBeenCalledWith("host", "/home/me/out/chart.png")
    })
    expect(pathKindsMock).toHaveBeenCalledWith("host", ["/home/me/out/chart.png"])
  })

  it("leaves paths to the app in mouse mode and does not open remote folders", async () => {
    expect(activateTappedLink("host", KEY, { kind: "path", target: "src/main.rs" }, true)).toBe(false)
    pathKindsMock.mockResolvedValue(["directory"])
    activateTappedLink("host", KEY, { kind: "path", target: "/srv" }, false)
    await vi.waitFor(() => {
      expect(pathKindsMock).toHaveBeenCalledWith("host", ["/srv"])
    })
    activateTappedLink("local", "local:1", { kind: "path", target: "/srv" }, false)
    await vi.waitFor(() => {
      expect(openPlaceFileMock).toHaveBeenCalledWith("local", "/srv")
    })
    expect(openPlaceFileMock).toHaveBeenCalledTimes(1)
  })

  it("opens clicked links: URLs in the browser, files on the device", () => {
    openLink("host", { kind: "url", target: "https://example.com" })
    openLink("host", { kind: "file", target: "/srv/notes.md" })
    expect(openUrlMock).toHaveBeenCalledWith("https://example.com")
    expect(openPlaceFileMock).toHaveBeenCalledWith("host", "/srv/notes.md")
  })
})
