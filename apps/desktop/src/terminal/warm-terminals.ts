import { WebglAddon } from "@xterm/addon-webgl"
import { Terminal, type ILinkProvider } from "@xterm/xterm"

import { revealInFiles } from "@/files/files-state"
import { placeHome } from "@/dialogs/directory-field"
import {
  attach,
  detach,
  FRAME_ENDED,
  FRAME_LOST,
  FRAME_OUTPUT,
  FRAME_SNAPSHOT,
  openUrl,
  pasteClipboard,
  pasteFiles,
  pathKinds,
  resize,
  sendInput,
  type PlaceId,
} from "@/lib/ipc"
import { IS_MAC } from "@/lib/platform"
import { report } from "@/lib/report"
import { createStore } from "@/lib/store"
import { placesStore, sessionKey, type SessionKey } from "@/state/places"

import { linksForLine, parseFileUri, readLogicalLine, resolvePath, type FoundLink } from "./links"
import { linkHint, type LinkHint } from "./link-hint"
import { gridFor, type Box, type Grid } from "./pane-grid"
import { runPaste } from "./paste"

type Condition = "attaching" | "live" | "lost" | "ended"

export type WarmTerminal = {
  host: HTMLDivElement
  term: Terminal
  fit: (box: Box) => void
  pasteDropped: (paths: string[]) => void
  hideLinkHint: () => void
  dispose: () => void
}

const THEME = {
  background: "#1c1c1c",
  foreground: "#e6e6e6",
  cursor: "#f2a33a",
  selectionBackground: "#f2a33a55",
}

const encoder = new TextEncoder()

const WEBGL = IS_MAC

const HOLDER_ANSWERED_QUERIES = [
  { final: "c" },
  { prefix: ">", final: "c" },
  { final: "n" },
  { intermediates: "$", final: "p" },
  { prefix: "?", intermediates: "$", final: "p" },
]

const warm = new Map<SessionKey, WarmTerminal>()

export const conditions = createStore<ReadonlyMap<SessionKey, Condition>>(new Map())

function cellOf(term: Terminal): Box | null {
  const { width, height } = term._core._renderService.dimensions.device.cell
  if (width === 0 || height === 0) return null
  return { width: width / window.devicePixelRatio, height: height / window.devicePixelRatio }
}

function resizeAndDraw(term: Terminal, grid: Grid) {
  const service = term._core._renderService
  const { width, height } = service.dimensions.css.canvas
  term.resize(grid.cols, grid.rows)
  const after = service.dimensions.css.canvas
  if (after.width !== width || after.height !== height) service._renderRows(0, term.rows - 1)
}

function setCondition(key: SessionKey, condition: Condition) {
  conditions.set(new Map(conditions.get()).set(key, condition))
}

function binaryBytes(data: string): Uint8Array {
  return Uint8Array.from(data, (char) => char.charCodeAt(0) & 0xff)
}

function loadWebgl(term: Terminal) {
  try {
    const webgl = new WebglAddon()
    webgl.onContextLoss(() => {
      console.warn("terminal WebGL context lost, using the DOM renderer")
      webgl.dispose()
      term.refresh(0, term.rows - 1)
    })
    term.loadAddon(webgl)
  } catch (error) {
    report(error)
  }
}

function isPasteKey(event: KeyboardEvent): boolean {
  if (event.key.toLowerCase() !== "v" || event.altKey) return false
  return IS_MAC ? event.metaKey && !event.ctrlKey && !event.shiftKey : event.ctrlKey && event.shiftKey && !event.metaKey
}

function opensLink(event: MouseEvent): boolean {
  return IS_MAC ? event.metaKey : event.ctrlKey
}

function linkAction(link: Pick<FoundLink, "kind">): string {
  return link.kind === "url" ? "Open in browser" : "Show in Files"
}

function openLink(place: PlaceId, link: Pick<FoundLink, "kind" | "target">) {
  if (link.kind === "url") openUrl(link.target).catch(report)
  else revealInFiles(place, link.target, link.kind)
}

function revealFileUri(place: PlaceId, uri: string) {
  const path = parseFileUri(uri)
  if (path === null) return
  pathKinds(place, [path]).then(([kind]) => {
    if (kind) revealInFiles(place, path, kind)
  }, report)
}

async function pathResolver(place: PlaceId, key: SessionKey): Promise<((target: string) => string) | null> {
  const home = await placeHome(place).catch((error: unknown) => {
    report(error)
    return null
  })
  if (home === null) return null
  const cwd = placesStore.get().sessions.get(key)?.session.cwd ?? home
  return (target) => resolvePath(target, cwd, home)
}

function linkProvider(term: Terminal, place: PlaceId, key: SessionKey, hint: LinkHint): ILinkProvider {
  return {
    provideLinks(row, callback) {
      const line = readLogicalLine((y) => term.buffer.active.getLine(y), row - 1)
      pathResolver(place, key)
        .then((resolve) => linksForLine(line, row, resolve, (paths) => pathKinds(place, paths)))
        .then(
          (links) => {
            callback(
              links.map((link) => ({
                range: link.range,
                text: link.text,
                activate: (event) => {
                  if (!opensLink(event)) return
                  hint.hide()
                  openLink(place, link)
                },
                hover: () => {
                  hint.show(link.range, linkAction(link))
                },
                leave: hint.hide,
              })),
            )
          },
          (error: unknown) => {
            report(error)
            callback(undefined)
          },
        )
    },
  }
}

function open(slot: HTMLElement, place: PlaceId, session: number, key: SessionKey): WarmTerminal {
  const host = document.createElement("div")
  host.className = "size-full"
  host.dataset.testid = "terminal"
  slot.append(host)
  const term = new Terminal({
    fontFamily: '"JetBrains Mono", "SF Mono", Menlo, "DejaVu Sans Mono", monospace',
    fontSize: 13,
    scrollback: 5000,
    cursorBlink: false,
    theme: THEME,
  })
  term.open(host)
  const hint = linkHint(term)
  term.options.linkHandler = {
    allowNonHttpProtocols: true,
    activate: (event, uri) => {
      if (!opensLink(event)) return
      hint.hide()
      if (/^https?:/i.test(uri)) openUrl(uri).catch(report)
      else revealFileUri(place, uri)
    },
    hover: (_event, uri, range) => {
      hint.show(range, uri)
    },
    leave: hint.hide,
  }
  if (WEBGL) loadWebgl(term)
  for (const query of HOLDER_ANSWERED_QUERIES) term.parser.registerCsiHandler(query, () => true)
  setCondition(key, "attaching")

  let attachment: number | null = null
  let disposed = false
  let replays = 0
  const pendingInserts: string[] = []
  const insert = (text: string) => {
    if (disposed) return
    if (replays > 0) pendingInserts.push(text)
    else term.paste(text)
  }
  const onFrame = (tag: number, bytes: Uint8Array) => {
    if (tag === FRAME_OUTPUT) {
      term.write(bytes)
    } else if (tag === FRAME_SNAPSHOT) {
      term.reset()
      replays += 1
      term.write(bytes, () => {
        replays -= 1
        if (replays === 0) for (const text of pendingInserts.splice(0)) term.paste(text)
      })
      setCondition(key, "live")
    } else if (tag === FRAME_LOST) {
      setCondition(key, "lost")
    } else if (tag === FRAME_ENDED) {
      setCondition(key, "ended")
    }
  }
  let attaching = false
  const startAttach = () => {
    attaching = true
    const sent = { cols: term.cols, rows: term.rows }
    attach(place, session, sent, onFrame).then((id) => {
      if (disposed) {
        void detach(id).catch(report)
        return
      }
      attachment = id
      if (term.cols !== sent.cols || term.rows !== sent.rows) {
        resize(id, { cols: term.cols, rows: term.rows }).catch(report)
      }
    }, report)
  }

  let fittedBox: Box | null = null
  let fittedCell: Box | null = null
  const fit = (box: Box) => {
    const cell = cellOf(term)
    fittedBox = box
    fittedCell = cell
    if (!cell) return
    const grid = gridFor(box, cell)
    if (grid.cols !== term.cols || grid.rows !== term.rows) resizeAndDraw(term, grid)
    if (!attaching) startAttach()
  }

  const typed = term.onData((data) => {
    if (replays > 0) return
    sendInput(place, session, encoder.encode(data)).catch(report)
  })
  const binary = term.onBinary((data) => {
    if (replays > 0) return
    sendInput(place, session, binaryBytes(data)).catch(report)
  })
  const resized = term.onResize((size) => {
    if (attachment !== null) resize(attachment, size).catch(report)
  })
  let swallowNativePaste = false
  term.attachCustomKeyEventHandler((event) => {
    const paste = isPasteKey(event)
    if (event.type !== "keypress") swallowNativePaste = paste && event.type === "keydown"
    if (!paste) return true
    if (event.type === "keydown") {
      event.preventDefault()
      if (event.repeat) return false
      void runPaste(key, (onProgress) => pasteClipboard(place, session, onProgress), insert)
    }
    return false
  })
  const onNativePaste = (event: ClipboardEvent) => {
    if (!swallowNativePaste) return
    swallowNativePaste = false
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  host.addEventListener("paste", onNativePaste, true)
  const links = term.registerLinkProvider(linkProvider(term, place, key, hint))
  const pasteDropped = (paths: string[]) => {
    term.focus()
    void runPaste(key, (onProgress) => pasteFiles(place, session, paths, onProgress), insert)
  }

  const rendered = term.onRender(() => {
    const cell = cellOf(term)
    if (fittedBox && cell && (cell.width !== fittedCell?.width || cell.height !== fittedCell.height)) fit(fittedBox)
  })

  const dispose = () => {
    disposed = true
    typed.dispose()
    binary.dispose()
    resized.dispose()
    rendered.dispose()
    links.dispose()
    host.removeEventListener("paste", onNativePaste, true)
    if (attachment !== null) detach(attachment).catch(report)
    term.dispose()
    host.remove()
  }
  return { host, term, fit, pasteDropped, hideLinkHint: hint.hide, dispose }
}

export function showTerminal(slot: HTMLElement, place: PlaceId, session: number): WarmTerminal {
  const key = sessionKey(place, session)
  const existing = warm.get(key)
  if (existing) {
    existing.hideLinkHint()
    slot.append(existing.host)
    return existing
  }
  const created = open(slot, place, session, key)
  warm.set(key, created)
  return created
}

export function pasteDropped(key: SessionKey, paths: string[]) {
  warm.get(key)?.pasteDropped(paths)
}

export function disposeGone(isGone: (key: SessionKey) => boolean) {
  const gone = [...warm.keys()].filter(isGone)
  if (gone.length === 0) return
  const remaining = new Map(conditions.get())
  for (const key of gone) {
    warm.get(key)?.dispose()
    warm.delete(key)
    remaining.delete(key)
  }
  conditions.set(remaining)
}
