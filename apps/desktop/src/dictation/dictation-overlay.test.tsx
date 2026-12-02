import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }))

import { DictationOverlayPill, isDictationOverlayWindow } from "./dictation-overlay"
import { formatBytes, formatHotkey, hotkeyFromKeyboardEvent } from "./ipc"

describe("DictationOverlayPill", () => {
  it("renders nothing when idle", () => {
    const html = renderToStaticMarkup(
      <DictationOverlayPill state={{ phase: "idle", level: 0, text: null, error: null, autoPasted: false }} />,
    )
    expect(html).toBe("")
  })

  it("renders live waveform bars when listening", () => {
    const html = renderToStaticMarkup(
      <DictationOverlayPill state={{ phase: "listening", level: 0.6, text: null, error: null, autoPasted: false }} />,
    )
    expect(html).toContain('data-phase="listening"')
    expect(html).toContain("data-waveform")
    expect(html).not.toContain("Esc")
  })

  it("renders lock indicator and Esc hint in hands-free locked mode", () => {
    const html = renderToStaticMarkup(
      <DictationOverlayPill state={{ phase: "locked", level: 0.75, text: null, error: null, autoPasted: false }} />,
    )
    expect(html).toContain('data-phase="locked"')
    expect(html).toContain("data-waveform")
    expect(html).toContain("<kbd")
    expect(html).toContain("Esc")
  })

  it("renders transcribing spinner state", () => {
    const html = renderToStaticMarkup(
      <DictationOverlayPill state={{ phase: "transcribing", level: 0, text: null, error: null, autoPasted: false }} />,
    )
    expect(html).toContain('data-phase="transcribing"')
    expect(html).toContain("Transcribing…")
  })

  it("renders Pasted vs Copied labels cleanly", () => {
    const pasted = renderToStaticMarkup(
      <DictationOverlayPill state={{ phase: "pasted", level: 0, text: "Hello", error: null, autoPasted: true }} />,
    )
    expect(pasted).toContain("Pasted")

    const copied = renderToStaticMarkup(
      <DictationOverlayPill state={{ phase: "pasted", level: 0, text: "Hello", error: null, autoPasted: false }} />,
    )
    expect(copied).toContain("Copied")
  })

  it("renders error state with message", () => {
    const html = renderToStaticMarkup(
      <DictationOverlayPill
        state={{ phase: "error", level: 0, text: null, error: "Microphone access denied", autoPasted: false }}
      />,
    )
    expect(html).toContain('data-phase="error"')
    expect(html).toContain("Microphone access denied")
  })
})

describe("dictation overlay helpers", () => {
  it("detects dictation overlay window query parameter", () => {
    expect(isDictationOverlayWindow("?window=dictation-overlay")).toBe(true)
    expect(isDictationOverlayWindow("?window=dictation-overlay&preview=locked")).toBe(true)
    expect(isDictationOverlayWindow("?mobile=1")).toBe(false)
    expect(isDictationOverlayWindow("")).toBe(false)
  })

  it("formats hotkeys and parses keyboard events", () => {
    expect(formatHotkey({ kind: "modifier", key: "rightOption" })).toBe("Right ⌥")
    expect(formatHotkey({ kind: "combo", modifiers: ["option"], code: "Space", label: "⌥Space" })).toBe("⌥Space")
    expect(formatBytes(670 * 1024 * 1024)).toBe("670 MB")

    const combo = hotkeyFromKeyboardEvent({
      code: "Space",
      altKey: true,
      ctrlKey: false,
      shiftKey: false,
      metaKey: false,
    } as KeyboardEvent)
    expect(combo).toEqual({ kind: "combo", modifiers: ["option"], code: "Space", label: "⌥Space" })

    const rightOpt = hotkeyFromKeyboardEvent({
      code: "AltRight",
      altKey: true,
      ctrlKey: false,
      shiftKey: false,
      metaKey: false,
    } as KeyboardEvent)
    expect(rightOpt).toEqual({ kind: "modifier", key: "rightOption" })
  })
})
