import { describe, expect, it, vi } from "vitest"

import {
  createClientClipboard,
  createOsc52Handler,
  createTerminalCopyController,
  decodeBase64Utf8,
  encodeBase64Utf8,
  formatOsc52Response,
  isCopyKey,
  parseOsc52,
  type ClientClipboard,
  type CopyKeyEvent,
  type NativeCopyEvent,
} from "./clipboard"

const decoder = new TextDecoder("utf-8")

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

function keyEvent(overrides: Partial<CopyKeyEvent> = {}): CopyKeyEvent & { prevented: boolean } {
  const event = {
    type: "keydown",
    key: "c",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    prevented: false,
    preventDefault() {
      event.prevented = true
    },
    ...overrides,
  }
  return event
}

function nativeCopyEvent(): NativeCopyEvent & {
  written: Record<string, string>
  prevented: boolean
  stopped: boolean
} {
  const written: Record<string, string> = {}
  const event = {
    written,
    prevented: false,
    stopped: false,
    clipboardData: {
      setData(format: string, data: string) {
        written[format] = data
      },
    },
    preventDefault() {
      event.prevented = true
    },
    stopImmediatePropagation() {
      event.stopped = true
    },
  }
  return event
}

function feedOsc52Sequence(raw: string, onOsc52: (data: string) => boolean): boolean {
  const prefix = "\x1b]52;"
  if (!raw.startsWith(prefix)) return false
  if (raw.endsWith("\x07")) return onOsc52(raw.slice(prefix.length, -1))
  if (raw.endsWith("\x1b\\")) return onOsc52(raw.slice(prefix.length, -2))
  return false
}

describe("base64 UTF-8 and OSC 52 parsing", () => {
  it("round-trips UTF-8 text including accents, CJK, emoji, and newlines", () => {
    const sample = "Hola Fernando! 日本語 🚀\nline 2\tindented"
    const encoded = encodeBase64Utf8(sample)
    expect(encoded).not.toBeNull()
    expect(decodeBase64Utf8(encoded ?? "")).toBe(sample)
  })

  it("handles unpadded and whitespace-wrapped base64 safely", () => {
    expect(decodeBase64Utf8("SGVsbG8")).toBe("Hello")
    expect(decodeBase64Utf8("SGVs\r\n bG8=\t")).toBe("Hello")
    expect(decodeBase64Utf8("")).toBe("")
  })

  it("rejects malformed base64 and invalid selection targets without throwing", () => {
    expect(decodeBase64Utf8("!!!not-base64!!!")).toBeNull()
    expect(decodeBase64Utf8("a")).toBeNull()
    expect(decodeBase64Utf8("YQ=a")).toBeNull()
    expect(parseOsc52("missing-semicolon")).toBeNull()
    expect(parseOsc52("c\x1b;?")).toBeNull()
    expect(parseOsc52("x;SGVsbG8=")).toBeNull()
  })

  it("enforces byte size limits on decode and encode", () => {
    const allowed = encodeBase64Utf8("abcd", 4)
    expect(allowed).toBe("YWJjZA==")
    expect(decodeBase64Utf8(allowed ?? "", 4)).toBe("abcd")
    expect(encodeBase64Utf8("abcde", 4)).toBeNull()
    expect(decodeBase64Utf8(encodeBase64Utf8("abcde", 10) ?? "", 4)).toBeNull()
  })

  it("parses write, clear, read, and empty selection targets", () => {
    expect(parseOsc52("c;SGVsbG8=")).toEqual({ kind: "write", selection: "c", text: "Hello" })
    expect(parseOsc52(";SGVsbG8=")).toEqual({ kind: "write", selection: "c", text: "Hello" })
    expect(parseOsc52("p;")).toEqual({ kind: "write", selection: "p", text: "" })
    expect(parseOsc52("c;?")).toEqual({ kind: "read", selection: "c" })
    expect(parseOsc52(";?")).toEqual({ kind: "read", selection: "c" })
  })

  it("formats OSC 52 responses with BEL terminator", () => {
    const reply = formatOsc52Response("c", "café")
    expect(reply).not.toBeNull()
    expect(decoder.decode(reply ?? new Uint8Array())).toBe(`\x1b]52;c;${encodeBase64Utf8("café") ?? ""}\x07`)
    const emptyReply = formatOsc52Response("", "")
    expect(decoder.decode(emptyReply ?? new Uint8Array())).toBe("\x1b]52;c;\x07")
    expect(formatOsc52Response("bad\x1b", "ok")).toBeNull()
  })
})

describe("createOsc52Handler", () => {
  it("writes decoded UTF-8 text for BEL and ST terminated OSC 52 sequences", async () => {
    const write = vi.fn<ClientClipboard["write"]>().mockResolvedValue(undefined)
    const read = vi.fn<ClientClipboard["read"]>().mockResolvedValue(null)
    const sendReply = vi.fn<(bytes: Uint8Array) => void>()
    const handler = createOsc52Handler({
      clipboard: { read, write },
      isReplaying: () => false,
      sendReply,
    })

    const belPayload = encodeBase64Utf8("copiado con BEL ✓") ?? ""
    const stPayload = encodeBase64Utf8("copiado con ST 🎉") ?? ""
    expect(feedOsc52Sequence(`\x1b]52;c;${belPayload}\x07`, handler)).toBe(true)
    expect(feedOsc52Sequence(`\x1b]52;cp;${stPayload}\x1b\\`, handler)).toBe(true)
    await flushMicrotasks()

    expect(write.mock.calls).toEqual([["copiado con BEL ✓"], ["copiado con ST 🎉"]])
    expect(sendReply).not.toHaveBeenCalled()
  })

  it("clears clipboard on empty payload and ignores invalid base64 or oversized writes", async () => {
    const write = vi.fn<ClientClipboard["write"]>().mockResolvedValue(undefined)
    const handler = createOsc52Handler({
      clipboard: { read: vi.fn().mockResolvedValue(null), write },
      isReplaying: () => false,
      sendReply: vi.fn(),
      maxBytes: 8,
    })

    handler("c;")
    handler("c;***invalid***")
    handler(`c;${encodeBase64Utf8("123456789", 32) ?? ""}`)
    await flushMicrotasks()

    expect(write.mock.calls).toEqual([[""]])
  })

  it("suppresses OSC 52 writes and reads during scrollback replay", async () => {
    const write = vi.fn<ClientClipboard["write"]>().mockResolvedValue(undefined)
    const read = vi.fn<ClientClipboard["read"]>().mockResolvedValue("secret")
    const sendReply = vi.fn<(bytes: Uint8Array) => void>()
    let replaying = true
    const handler = createOsc52Handler({
      clipboard: { read, write },
      isReplaying: () => replaying,
      sendReply,
    })

    handler(`c;${encodeBase64Utf8("stale replay") ?? ""}`)
    handler("c;?")
    await flushMicrotasks()

    expect(write).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(sendReply).not.toHaveBeenCalled()

    replaying = false
    handler(`c;${encodeBase64Utf8("live output") ?? ""}`)
    await flushMicrotasks()
    expect(write.mock.calls).toEqual([["live output"]])
  })

  it("replies with base64 clipboard text on OSC 52 read and handles empty clipboard", async () => {
    const read = vi.fn<ClientClipboard["read"]>().mockResolvedValueOnce("hello 日本語").mockResolvedValueOnce(null)
    const sendReply = vi.fn<(bytes: Uint8Array) => void>()
    const handler = createOsc52Handler({
      clipboard: { read, write: vi.fn().mockResolvedValue(undefined) },
      isReplaying: () => false,
      sendReply,
    })

    handler("c;?")
    handler(";?")
    await flushMicrotasks()

    const replies = sendReply.mock.calls.map(([bytes]) => decoder.decode(bytes))
    expect(replies).toEqual([
      `\x1b]52;c;${encodeBase64Utf8("hello 日本語") ?? ""}\x07`,
      "\x1b]52;c;\x07",
    ])
  })

  it("aborts in-flight OSC 52 read reply if terminal is disposed or replaying", async () => {
    let resolveRead: (value: string | null) => void = () => {}
    const read = vi.fn<ClientClipboard["read"]>(
      () =>
        new Promise<string | null>((resolve) => {
          resolveRead = resolve
        }),
    )
    const sendReply = vi.fn<(bytes: Uint8Array) => void>()
    let disposed = false
    const handler = createOsc52Handler({
      clipboard: { read, write: vi.fn().mockResolvedValue(undefined) },
      isReplaying: () => false,
      isDisposed: () => disposed,
      sendReply,
    })

    handler("c;?")
    disposed = true
    resolveRead("late clipboard")
    await flushMicrotasks()

    expect(sendReply).not.toHaveBeenCalled()
  })
})

describe("terminal copy shortcuts and native copy", () => {
  it("recognizes Cmd+C on macOS and Ctrl+Shift+C on Linux/Windows without matching plain Ctrl+C", () => {
    expect(isCopyKey(keyEvent({ key: "c", metaKey: true }), true)).toBe(true)
    expect(isCopyKey(keyEvent({ key: "C", ctrlKey: true, shiftKey: true }), false)).toBe(true)
    expect(isCopyKey(keyEvent({ key: "c", ctrlKey: true }), true)).toBe(false)
    expect(isCopyKey(keyEvent({ key: "c", ctrlKey: true }), false)).toBe(false)
  })

  it("copies selection on macOS Cmd+C, swallows follow-up native copy, and preserves empty Cmd+C and Ctrl+C", async () => {
    const write = vi.fn<ClientClipboard["write"]>().mockResolvedValue(undefined)
    let selection = "selected terminal text"
    const controller = createTerminalCopyController({
      hasSelection: () => selection.length > 0,
      getSelection: () => selection,
      clipboard: { read: vi.fn().mockResolvedValue(null), write },
      mac: true,
    })

    const cmdC = keyEvent({ key: "c", metaKey: true })
    expect(controller.onKeyEvent(cmdC)).toBe(false)
    expect(cmdC.prevented).toBe(true)

    const duplicateNative = nativeCopyEvent()
    controller.onNativeCopy(duplicateNative)
    expect(duplicateNative.prevented).toBe(true)
    expect(duplicateNative.stopped).toBe(true)
    expect(duplicateNative.written).toEqual({})

    const ctrlC = keyEvent({ key: "c", ctrlKey: true })
    expect(controller.onKeyEvent(ctrlC)).toBe(true)
    expect(ctrlC.prevented).toBe(false)

    selection = ""
    const emptyCmdC = keyEvent({ key: "c", metaKey: true })
    expect(controller.onKeyEvent(emptyCmdC)).toBe(true)
    expect(emptyCmdC.prevented).toBe(false)

    const emptyCtrlC = keyEvent({ key: "c", ctrlKey: true })
    expect(controller.onKeyEvent(emptyCtrlC)).toBe(true)

    await flushMicrotasks()
    expect(write.mock.calls).toEqual([["selected terminal text"]])
  })

  it("copies selection on Linux/Windows Ctrl+Shift+C and passes through plain Ctrl+C", async () => {
    const write = vi.fn<ClientClipboard["write"]>().mockResolvedValue(undefined)
    let selection = "linux selection"
    const controller = createTerminalCopyController({
      hasSelection: () => selection.length > 0,
      getSelection: () => selection,
      clipboard: { read: vi.fn().mockResolvedValue(null), write },
      mac: false,
    })

    const copyKey = keyEvent({ key: "C", ctrlKey: true, shiftKey: true })
    expect(controller.onKeyEvent(copyKey)).toBe(false)
    expect(copyKey.prevented).toBe(true)

    const sigintWithSelection = keyEvent({ key: "c", ctrlKey: true })
    expect(controller.onKeyEvent(sigintWithSelection)).toBe(true)

    selection = ""
    const emptyCopyKey = keyEvent({ key: "C", ctrlKey: true, shiftKey: true })
    expect(controller.onKeyEvent(emptyCopyKey)).toBe(false)
    expect(emptyCopyKey.prevented).toBe(true)

    const sigintEmpty = keyEvent({ key: "c", ctrlKey: true })
    expect(controller.onKeyEvent(sigintEmpty)).toBe(true)

    await flushMicrotasks()
    expect(write.mock.calls).toEqual([["linux selection"]])
  })

  it("handles native copy event (menu Edit -> Copy) and writes to client clipboard", async () => {
    const write = vi.fn<ClientClipboard["write"]>().mockResolvedValue(undefined)
    const controller = createTerminalCopyController({
      hasSelection: () => true,
      getSelection: () => "menu copied text",
      clipboard: { read: vi.fn().mockResolvedValue(null), write },
      mac: true,
    })

    const copyEvent = nativeCopyEvent()
    controller.onNativeCopy(copyEvent)
    await flushMicrotasks()

    expect(copyEvent.prevented).toBe(true)
    expect(copyEvent.stopped).toBe(true)
    expect(copyEvent.written["text/plain"]).toBe("menu copied text")
    expect(write.mock.calls).toEqual([["menu copied text"]])
  })
})

describe("createClientClipboard", () => {
  it("uses native Tauri clipboard when running in Tauri and falls back to navigator.clipboard outside Tauri", async () => {
    const native = {
      read: vi.fn().mockResolvedValue("native text"),
      write: vi.fn().mockResolvedValue(undefined),
    }
    const web = {
      readText: vi.fn().mockResolvedValue("web text"),
      writeText: vi.fn().mockResolvedValue(undefined),
    }

    const tauriClipboard = createClientClipboard(native, () => true, () => web)
    expect(await tauriClipboard.read()).toBe("native text")
    await tauriClipboard.write("hello native")
    expect(native.write).toHaveBeenCalledWith("hello native")
    expect(web.writeText).not.toHaveBeenCalled()

    const webClipboard = createClientClipboard(native, () => false, () => web)
    expect(await webClipboard.read()).toBe("web text")
    await webClipboard.write("hello web")
    expect(web.writeText).toHaveBeenCalledWith("hello web")
  })
})