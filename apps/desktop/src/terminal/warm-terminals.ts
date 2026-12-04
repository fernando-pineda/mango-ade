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
  FRAME_TAKEN_OVER,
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

import { createOsc52Handler, createTerminalCopyController, defaultClientClipboard } from "./clipboard"
import { findLinks, linksForLine, parseFileUri, readLogicalLine, resolvePath, type FoundLink } from "./links"
import { linkHint, type LinkHint, type MediaPreviewSource } from "./link-hint"
import { createMediaPreviewCache, extractMediaTargets, mediaInfoForPath } from "./media-preview-cache"
import { gridFor, type Box, type Grid } from "./pane-grid"
import { runPaste } from "./paste"
import "./terminal.css"

export type Condition = "attaching" | "live" | "lost" | "ended" | "taken-over"

export type FitOptions = {
  suppressResize?: boolean
  forceResize?: boolean
}

export type ShowTerminalOptions = {
  mobile?: boolean
  suppressResize?: boolean
}

export type WarmTerminal = {
  host: HTMLDivElement
  term: Terminal
  fit: (box: Box, options?: FitOptions) => void
  syncSize: (box?: Box) => void
  gridForBox: (box: Box | undefined) => Grid
  cellSize: () => Box | null
  openLinkAt: (col: number, viewportRow: number) => boolean
  pasteDropped: (paths: string[]) => void
  hideLinkHint: () => void
  dispose: () => void
}

function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

function terminalTheme() {
  return {
    background: token("--color-bg-page-primary"),
    foreground: token("--color-text-primary"),
    cursor: token("--color-action-primary-bg"),
    cursorAccent: token("--color-bg-page-primary"),
    selectionBackground: token("--color-bg-container-tertiary"),
  }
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

let themeObserver: MutationObserver | null = null

function followColorMode() {
  if (themeObserver) return
  themeObserver = new MutationObserver(() => {
    const theme = terminalTheme()
    for (const terminal of warm.values()) terminal.term.options.theme = theme
  })
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] })
}

const mediaPreviews = createMediaPreviewCache()
const MEDIA_SCAN_DEBOUNCE_MS = 120
const MEDIA_SCAN_BACKLOG_ROWS = 40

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

function mediaSourceFor(place: PlaceId, path: string): MediaPreviewSource | undefined {
  if (mediaInfoForPath(path) === null) return undefined
  return {
    getCached: () => mediaPreviews.getCached(place, path),
    load: () => mediaPreviews.load(place, path),
  }
}

function collectMediaRange(term: Terminal, startRow: number, endRow: number, candidates: Set<string>) {
  const buffer = term.buffer.active
  const clampedStart = Math.max(0, startRow)
  const clampedEnd = Math.min(buffer.length - 1, endRow)
  for (let row = clampedStart; row <= clampedEnd; row += 1) {
    if (row > clampedStart && buffer.getLine(row)?.isWrapped) continue
    const line = readLogicalLine((y) => buffer.getLine(y), row)
    for (const target of extractMediaTargets(line.text)) candidates.add(target)
  }
}

function linkProvider(term: Terminal, place: PlaceId, key: SessionKey, hint: LinkHint): ILinkProvider {
  return {
    provideLinks(row, callback) {
      const line = readLogicalLine((y) => term.buffer.active.getLine(y), row - 1)
      pathResolver(place, key)
        .then((resolve) => linksForLine(line, row, resolve, (paths) => pathKinds(place, paths)))
        .then(
          (links) => {
            for (const link of links) {
              if ((link.kind === "file" || link.kind === "symlink") && mediaInfoForPath(link.target) !== null) {
                void mediaPreviews.preload(place, link.target)
              }
            }
            callback(
              links.map((link) => {
                const media =
                  link.kind === "file" || link.kind === "symlink" ? mediaSourceFor(place, link.target) : undefined
                return {
                  range: link.range,
                  text: link.text,
                  activate: (event) => {
                    if (!opensLink(event)) return
                    hint.hide()
                    openLink(place, link)
                  },
                  hover: (event) => {
                    hint.show(link.range, linkAction(link), { modifier: opensLink(event), media })
                  },
                  leave: hint.hide,
                }
              }),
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

function open(
  slot: HTMLElement,
  place: PlaceId,
  session: number,
  key: SessionKey,
  options?: ShowTerminalOptions,
): WarmTerminal {
  const host = document.createElement("div")
  host.className = "terminal-host"
  host.dataset.testid = "terminal"
  slot.append(host)
  followColorMode()
  const term = new Terminal({
    fontFamily: token("--font-family-code"),
    fontSize: 13,
    scrollback: 5000,
    cursorBlink: false,
    minimumContrastRatio: 4.5,
    theme: terminalTheme(),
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
    hover: (event, uri, range) => {
      const filePath = parseFileUri(uri)
      const media = filePath !== null ? mediaSourceFor(place, filePath) : undefined
      if (filePath !== null && media !== undefined) void mediaPreviews.preload(place, filePath)
      hint.show(range, uri, { modifier: opensLink(event), media })
    },
    leave: hint.hide,
  }
  if (WEBGL) loadWebgl(term)
  for (const query of HOLDER_ANSWERED_QUERIES) term.parser.registerCsiHandler(query, () => true)
  setCondition(key, "attaching")

  const mobile = options?.mobile ?? false
  let suppressResize = options?.suppressResize ?? false
  let pendingResize = false
  let attachment: number | null = null
  let disposed = false
  let finished = false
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
      finished = true
      if (attachment !== null) {
        const id = attachment
        attachment = null
        detach(id).catch(report)
      }
      setCondition(key, "ended")
    } else if (tag === FRAME_TAKEN_OVER) {
      finished = true
      if (attachment !== null) {
        const id = attachment
        attachment = null
        detach(id).catch(report)
      }
      setCondition(key, "taken-over")
    }
  }
  let attaching = false
  const startAttach = () => {
    attaching = true
    pendingResize = false
    const sent = { cols: term.cols, rows: term.rows }
    attach(place, session, sent, onFrame, { mobile }).then(
      (id) => {
        if (disposed || finished) {
          void detach(id).catch(report)
          return
        }
        attachment = id
        if (!suppressResize && (pendingResize || term.cols !== sent.cols || term.rows !== sent.rows)) {
          pendingResize = false
          resize(id, { cols: term.cols, rows: term.rows }).catch(report)
        }
      },
      (error: unknown) => {
        attaching = false
        if (!disposed) setCondition(key, "lost")
        report(error)
      },
    )
  }

  let fittedBox: Box | null = null
  let fittedCell: Box | null = null
  const fit = (box: Box, fitOptions?: FitOptions) => {
    if (fitOptions?.suppressResize !== undefined) suppressResize = fitOptions.suppressResize
    const cell = cellOf(term)
    fittedBox = box
    fittedCell = cell
    if (!cell) return
    const grid = gridFor(box, cell)
    const changed = grid.cols !== term.cols || grid.rows !== term.rows
    if (changed) resizeAndDraw(term, grid)
    if (!attaching) {
      startAttach()
      return
    }
    if (fitOptions?.forceResize && !suppressResize && !changed) {
      if (attachment !== null) resize(attachment, { cols: term.cols, rows: term.rows }).catch(report)
      else pendingResize = true
    }
  }

  const syncSize = (box?: Box) => {
    suppressResize = false
    const target = box ?? fittedBox
    if (target) {
      fit(target, { suppressResize: false, forceResize: true })
      return
    }
    if (attachment !== null) resize(attachment, { cols: term.cols, rows: term.rows }).catch(report)
    else pendingResize = true
  }

  const gridForBox = (box: Box | undefined): Grid => {
    const target = box ?? fittedBox
    const cell = cellOf(term)
    if (target && cell) return gridFor(target, cell)
    return { cols: term.cols, rows: term.rows }
  }

  const typed = term.onData((data) => {
    if (replays > 0) return
    sendInput(place, session, encoder.encode(data)).catch(report)
  })
  const binary = term.onBinary((data) => {
    if (replays > 0) return
    sendInput(place, session, binaryBytes(data)).catch(report)
  })
  const osc52 = term.parser.registerOscHandler(
    52,
    createOsc52Handler({
      clipboard: defaultClientClipboard,
      isReplaying: () => replays > 0,
      isDisposed: () => disposed,
      sendReply: (bytes) => sendInput(place, session, bytes),
      onError: report,
    }),
  )
  const resized = term.onResize((size) => {
    if (suppressResize) return
    if (attachment !== null) resize(attachment, size).catch(report)
    else pendingResize = true
  })
  const copyController = createTerminalCopyController({
    hasSelection: () => term.hasSelection(),
    getSelection: () => term.getSelection(),
    clipboard: defaultClientClipboard,
    onError: report,
  })
  let swallowNativePaste = false
  term.attachCustomKeyEventHandler((event) => {
    const paste = isPasteKey(event)
    if (event.type !== "keypress") swallowNativePaste = paste && event.type === "keydown"
    if (paste) {
      if (event.type === "keydown") {
        event.preventDefault()
        if (event.repeat) return false
        void runPaste(key, (onProgress) => pasteClipboard(place, session, onProgress), insert)
      }
      return false
    }
    return copyController.onKeyEvent(event)
  })
  const onNativePaste = (event: ClipboardEvent) => {
    if (!swallowNativePaste) return
    swallowNativePaste = false
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  const onNativeCopy = (event: ClipboardEvent) => {
    copyController.onNativeCopy(event)
  }
  const onBlur = () => {
    swallowNativePaste = false
    copyController.reset()
  }
  host.addEventListener("paste", onNativePaste, true)
  host.addEventListener("copy", onNativeCopy, true)
  host.addEventListener("focusout", onBlur, true)
  const links = term.registerLinkProvider(linkProvider(term, place, key, hint))
  const pasteDropped = (paths: string[]) => {
    term.focus()
    void runPaste(key, (onProgress) => pasteFiles(place, session, paths, onProgress), insert)
  }

  const openLinkAt = (col: number, viewportRow: number): boolean => {
    const bufferRow = term.buffer.active.viewportY + viewportRow - 1
    if (bufferRow < 0 || bufferRow >= term.buffer.active.length) return false
    const row1 = bufferRow + 1
    const line = readLogicalLine((y) => term.buffer.active.getLine(y), bufferRow)
    for (const candidate of findLinks(line.text)) {
      const start = line.positions[candidate.start]
      const end = line.positions[candidate.end - 1]
      if (!start || !end) continue
      const afterStart = row1 > start.y || (row1 === start.y && col >= start.x)
      const beforeEnd = row1 < end.y || (row1 === end.y && col <= end.x)
      if (!afterStart || !beforeEnd) continue
      if (candidate.kind === "url") {
        openUrl(candidate.target).catch(report)
        return true
      }
      void pathResolver(place, key)
        .then((resolve) => {
          if (!resolve) return
          const resolved = resolve(candidate.target)
          return pathKinds(place, [resolved]).then(([kind]) => {
            if (kind) revealInFiles(place, resolved, kind)
          })
        })
        .catch(report)
      return true
    }
    return false
  }

  let scanTimer: ReturnType<typeof setTimeout> | null = null
  const scanOutputMedia = () => {
    scanTimer = null
    if (disposed) return
    const buffer = term.buffer.active
    const candidates = new Set<string>()
    collectMediaRange(term, buffer.baseY - MEDIA_SCAN_BACKLOG_ROWS, buffer.length - 1, candidates)
    if (buffer.viewportY < buffer.baseY) {
      collectMediaRange(term, buffer.viewportY, buffer.viewportY + term.rows - 1, candidates)
    }
    if (candidates.size === 0) return
    void pathResolver(place, key).then((resolve) => {
      if (disposed || resolve === null) return
      for (const target of candidates) void mediaPreviews.preload(place, resolve(target))
    })
  }
  const writeParsed = mobile
    ? null
    : term.onWriteParsed(() => {
        if (scanTimer !== null) clearTimeout(scanTimer)
        scanTimer = setTimeout(scanOutputMedia, MEDIA_SCAN_DEBOUNCE_MS)
      })

  const rendered = term.onRender(() => {
    const cell = cellOf(term)
    if (fittedBox && cell && (cell.width !== fittedCell?.width || cell.height !== fittedCell.height)) fit(fittedBox)
  })

  const dispose = () => {
    disposed = true
    if (scanTimer !== null) {
      clearTimeout(scanTimer)
      scanTimer = null
    }
    writeParsed?.dispose()
    osc52.dispose()
    typed.dispose()
    binary.dispose()
    resized.dispose()
    rendered.dispose()
    links.dispose()
    hint.dispose()
    host.removeEventListener("paste", onNativePaste, true)
    host.removeEventListener("copy", onNativeCopy, true)
    host.removeEventListener("focusout", onBlur, true)
    if (attachment !== null) detach(attachment).catch(report)
    term.dispose()
    host.remove()
  }
  return { host, term, fit, syncSize, gridForBox, cellSize: () => cellOf(term), openLinkAt, pasteDropped, hideLinkHint: hint.hide, dispose }
}

export function showTerminal(
  slot: HTMLElement,
  place: PlaceId,
  session: number,
  options?: ShowTerminalOptions,
): WarmTerminal {
  const key = sessionKey(place, session)
  const existing = warm.get(key)
  if (existing) {
    existing.hideLinkHint()
    slot.append(existing.host)
    return existing
  }
  const created = open(slot, place, session, key, options)
  warm.set(key, created)
  return created
}

export function disposeTerminal(key: SessionKey) {
  const existing = warm.get(key)
  if (!existing) return
  existing.dispose()
  warm.delete(key)
  const remaining = new Map(conditions.get())
  remaining.delete(key)
  conditions.set(remaining)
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
  if (warm.size === 0) mediaPreviews.clear()
  conditions.set(remaining)
}
