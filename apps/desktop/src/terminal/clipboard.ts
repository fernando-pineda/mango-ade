import { readClipboardText, writeClipboardText } from "@/lib/ipc"
import { IS_MAC } from "@/lib/platform"

export const MAX_OSC52_BYTES = 2 * 1024 * 1024

const VALID_SELECTION_RE = /^[cps0-7]*$/
const PADDED_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const BASE64_CHUNK_SIZE = 0x8000

const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8")

export type ClientClipboard = {
  read: () => Promise<string | null>
  write: (text: string) => Promise<void>
}

export type Osc52Command =
  | { kind: "read"; selection: string }
  | { kind: "write"; selection: string; text: string }

export type Osc52HandlerOptions = {
  clipboard: ClientClipboard
  isReplaying: () => boolean
  isDisposed?: () => boolean
  sendReply: (bytes: Uint8Array) => Promise<void> | void
  onError?: (error: unknown) => void
  maxBytes?: number
}

export type CopyKeyEvent = Pick<KeyboardEvent, "type" | "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "repeat"> & {
  preventDefault: () => void
}

export type NativeCopyEvent = {
  clipboardData: Pick<DataTransfer, "setData"> | null
  preventDefault: () => void
  stopImmediatePropagation: () => void
}

export type TerminalCopyController = {
  onKeyEvent: (event: CopyKeyEvent) => boolean
  onNativeCopy: (event: NativeCopyEvent) => void
  reset: () => void
}

function hasTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in window &&
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ != null
  )
}

export type BrowserClipboard = {
  readText?: () => Promise<string>
  writeText?: (text: string) => Promise<void>
}

function browserClipboard(): BrowserClipboard | null {
  if (typeof navigator === "undefined") return null
  return navigator.clipboard
}

export function createClientClipboard(
  native: ClientClipboard = { read: readClipboardText, write: writeClipboardText },
  isTauri: () => boolean = hasTauriRuntime,
  fallback: () => BrowserClipboard | null = browserClipboard,
): ClientClipboard {
  return {
    async read(): Promise<string | null> {
      if (isTauri()) {
        try {
          return await native.read()
        } catch (error) {
          const web = fallback()
          if (typeof web?.readText === "function") {
            const text = await web.readText()
            return text === "" ? null : text
          }
          throw error
        }
      }
      const web = fallback()
      if (typeof web?.readText !== "function") return null
      const text = await web.readText()
      return text === "" ? null : text
    },
    async write(text: string): Promise<void> {
      if (isTauri()) {
        try {
          await native.write(text)
          return
        } catch (error) {
          const web = fallback()
          if (typeof web?.writeText === "function") {
            await web.writeText(text)
            return
          }
          throw error
        }
      }
      const web = fallback()
      if (typeof web?.writeText === "function") await web.writeText(text)
    },
  }
}

export const defaultClientClipboard = createClientClipboard()

export function encodeBase64Utf8(text: string, maxBytes: number = MAX_OSC52_BYTES): string | null {
  const bytes = encoder.encode(text)
  if (bytes.byteLength > maxBytes) return null
  if (bytes.byteLength === 0) return ""
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_SIZE) {
    const slice = bytes.subarray(offset, offset + BASE64_CHUNK_SIZE)
    chunks.push(String.fromCharCode(...slice))
  }
  return btoa(chunks.join(""))
}

export function decodeBase64Utf8(payload: string, maxBytes: number = MAX_OSC52_BYTES): string | null {
  const cleaned = payload.replace(/[\t\n\r ]+/g, "")
  if (cleaned.length === 0) return ""
  const maxEncodedLength = Math.ceil(maxBytes / 3) * 4
  if (cleaned.length > maxEncodedLength) return null
  const remainder = cleaned.length % 4
  if (remainder === 1) return null
  const padded = remainder === 0 ? cleaned : cleaned + "=".repeat(4 - remainder)
  if (!PADDED_BASE64_RE.test(padded)) return null
  let binary: string
  try {
    binary = atob(padded)
  } catch {
    return null
  }
  if (binary.length > maxBytes) return null
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return decoder.decode(bytes)
}

export function parseOsc52(data: string, maxBytes: number = MAX_OSC52_BYTES): Osc52Command | null {
  const separator = data.indexOf(";")
  if (separator === -1) return null
  const rawSelection = data.slice(0, separator)
  if (!VALID_SELECTION_RE.test(rawSelection)) return null
  const selection = rawSelection === "" ? "c" : rawSelection
  const payload = data.slice(separator + 1)
  if (payload === "?") return { kind: "read", selection }
  if (payload === "") return { kind: "write", selection, text: "" }
  const text = decodeBase64Utf8(payload, maxBytes)
  if (text === null) return null
  return { kind: "write", selection, text }
}

export function formatOsc52Response(
  selection: string,
  text: string,
  maxBytes: number = MAX_OSC52_BYTES,
): Uint8Array | null {
  if (!VALID_SELECTION_RE.test(selection)) return null
  const target = selection === "" ? "c" : selection
  const encoded = encodeBase64Utf8(text, maxBytes)
  if (encoded === null) return null
  return encoder.encode(`\x1b]52;${target};${encoded}\x07`)
}

export function createOsc52Handler({
  clipboard,
  isReplaying,
  isDisposed,
  sendReply,
  onError,
  maxBytes = MAX_OSC52_BYTES,
}: Osc52HandlerOptions): (data: string) => boolean {
  const handleError = onError ?? (() => {})
  return (data: string): boolean => {
    if (isReplaying() || isDisposed?.()) return true
    const command = parseOsc52(data, maxBytes)
    if (command === null) return true
    if (command.kind === "write") {
      void Promise.resolve()
        .then(() => clipboard.write(command.text))
        .catch(handleError)
      return true
    }
    void Promise.resolve()
      .then(() => clipboard.read())
      .then((text) => {
        if (isDisposed?.() || isReplaying()) return
        const reply = formatOsc52Response(command.selection, text ?? "", maxBytes)
        if (reply === null) return
        return sendReply(reply)
      })
      .catch(handleError)
    return true
  }
}

export function isCopyKey(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
  mac: boolean = IS_MAC,
): boolean {
  if (event.key.toLowerCase() !== "c" || event.altKey) return false
  return mac
    ? event.metaKey && !event.ctrlKey && !event.shiftKey
    : event.ctrlKey && event.shiftKey && !event.metaKey
}

export function createTerminalCopyController({
  hasSelection,
  getSelection,
  clipboard,
  onError,
  mac = IS_MAC,
}: {
  hasSelection: () => boolean
  getSelection: () => string
  clipboard: ClientClipboard
  onError?: (error: unknown) => void
  mac?: boolean
}): TerminalCopyController {
  const handleError = onError ?? (() => {})
  let swallowNativeCopy = false

  return {
    onKeyEvent(event: CopyKeyEvent): boolean {
      const copy = isCopyKey(event, mac)
      const copyingSelection = copy && hasSelection()
      if (event.type !== "keypress") swallowNativeCopy = copyingSelection && event.type === "keydown"
      if (!copy) return true
      if (!copyingSelection) {
        if (!mac && event.type === "keydown") event.preventDefault()
        return mac
      }
      if (event.type === "keydown") {
        event.preventDefault()
        if (event.repeat) return false
        const text = getSelection()
        if (text.length > 0) {
          void Promise.resolve()
            .then(() => clipboard.write(text))
            .catch(handleError)
        }
      }
      return false
    },
    onNativeCopy(event: NativeCopyEvent): void {
      if (swallowNativeCopy) {
        swallowNativeCopy = false
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }
      if (!hasSelection()) return
      const text = getSelection()
      if (text.length === 0) return
      event.clipboardData?.setData("text/plain", text)
      event.preventDefault()
      event.stopImmediatePropagation()
      void Promise.resolve()
        .then(() => clipboard.write(text))
        .catch(handleError)
    },
    reset(): void {
      swallowNativeCopy = false
    },
  }
}