import type { IBufferRange } from "@xterm/xterm"

import { IS_MAC } from "@/lib/platform"

import type { MediaPreview } from "./media-preview-cache"

export type MediaPreviewSource = {
  getCached: () => MediaPreview | null
  load: () => Promise<MediaPreview | null>
}

type LinkHintOptions = {
  modifier?: boolean
  media?: MediaPreviewSource
}

export type LinkHintTerminal = {
  readonly element: { querySelector: (selector: string) => object | null } | undefined
  readonly cols: number
  readonly rows: number
  readonly buffer: { readonly active: { readonly viewportY: number } }
}

export type LinkHint = {
  show: (range: IBufferRange, action: string, options?: LinkHintOptions) => void
  hide: () => void
  dispose: () => void
}

const CLICK = IS_MAC ? "⌘-click" : "Ctrl+click"
const GAP = 2
const MAX_MEDIA_WIDTH_PX = 360
const MAX_MEDIA_HEIGHT_PX = 260
const COMPACT_CLASS =
  "xterm-hover pointer-events-none absolute z-10 flex max-w-[min(32rem,90%)] items-center gap-2 rounded-md bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md ring-1 ring-foreground/10"
const EXPANDED_CLASS =
  "xterm-hover pointer-events-none absolute z-10 flex max-w-[min(32rem,90%)] flex-col gap-1.5 rounded-md bg-popover p-2 text-xs text-popover-foreground shadow-md ring-1 ring-foreground/10"
const LOADING_CLASS =
  "flex min-w-[min(160px,100%)] items-center justify-center rounded border border-border/60 bg-background/50 px-3 py-2 text-[11px] text-muted-foreground"
const MEDIA_BOX_CLASS =
  "flex min-w-[min(220px,100%)] items-center justify-center overflow-hidden rounded border border-border/60 bg-background/50"
const MEDIA_EL_CLASS = "block max-h-[260px] max-w-[min(360px,100%)] rounded object-contain"

export function linkHint(term: LinkHintTerminal): LinkHint {
  const screen = term.element?.querySelector(".xterm-screen")
  if (!(screen instanceof HTMLElement)) throw new Error("the terminal has no screen to show link hints on")

  const hint = document.createElement("div")
  hint.className = COMPACT_CLASS
  hint.hidden = true

  const header = document.createElement("div")
  header.className = "flex min-w-0 items-center justify-between gap-2"
  const action = document.createElement("span")
  action.className = "min-w-0 wrap-anywhere"
  const click = document.createElement("span")
  click.className = "shrink-0 whitespace-nowrap text-muted-foreground"
  click.textContent = CLICK
  header.append(action, click)

  const preview = document.createElement("div")
  preview.hidden = true

  hint.append(header, preview)
  screen.append(hint)

  let activeRange: IBufferRange | null = null
  let activeMedia: MediaPreviewSource | undefined
  let activeVideo: HTMLVideoElement | null = null
  let modifierHeld = false
  let token = 0

  const releaseVideo = (video: HTMLVideoElement) => {
    video.pause()
    video.removeAttribute("src")
    video.load()
  }

  const clearPreview = () => {
    if (activeVideo !== null) {
      releaseVideo(activeVideo)
      activeVideo = null
    }
    preview.hidden = true
    preview.className = ""
    preview.textContent = ""
    preview.replaceChildren()
    hint.className = COMPACT_CLASS
  }

  const position = () => {
    if (activeRange === null || hint.hidden) return
    const maxMediaHeight = Math.min(MAX_MEDIA_HEIGHT_PX, Math.max(80, screen.clientHeight - 44))
    const mediaNode = preview.querySelector("img") ?? preview.querySelector("video")
    if (mediaNode instanceof HTMLElement) {
      mediaNode.style.maxHeight = `${String(maxMediaHeight)}px`
      mediaNode.style.maxWidth = `${String(MAX_MEDIA_WIDTH_PX)}px`
    }

    hint.style.left = "0px"
    hint.style.top = "0px"
    const rect = hint.getBoundingClientRect()
    const width = Math.ceil(rect.width)
    const height = Math.ceil(rect.height || hint.offsetHeight)
    const cellWidth = screen.clientWidth / term.cols
    const cellHeight = screen.clientHeight / term.rows
    const top = term.buffer.active.viewportY
    const below = (activeRange.end.y - top) * cellHeight + GAP
    const above = (activeRange.start.y - 1 - top) * cellHeight - GAP - height
    const fitsBelow = below + height <= screen.clientHeight
    const fitsAbove = above >= 0
    const spaceBelow = screen.clientHeight - below
    const spaceAbove = (activeRange.start.y - 1 - top) * cellHeight - GAP
    const preferredTop = fitsBelow ? below : fitsAbove ? above : spaceBelow >= spaceAbove ? below : above
    const clampedLeft = Math.max(0, Math.min((activeRange.start.x - 1) * cellWidth, screen.clientWidth - width))
    const clampedTop = Math.max(0, Math.min(preferredTop, screen.clientHeight - height))
    hint.style.left = `${String(clampedLeft)}px`
    hint.style.top = `${String(clampedTop)}px`
  }

  const showLoadedMedia = (media: MediaPreview, expectedToken: number) => {
    if (expectedToken !== token || activeRange === null || !modifierHeld) return
    clearPreview()
    hint.className = EXPANDED_CLASS
    preview.className = MEDIA_BOX_CLASS
    preview.hidden = false

    if (media.kind === "image") {
      const img = document.createElement("img")
      img.alt = ""
      img.className = MEDIA_EL_CLASS
      img.addEventListener("load", () => {
        if (expectedToken === token) position()
      })
      img.addEventListener("error", () => {
        if (expectedToken !== token) return
        clearPreview()
        position()
      })
      img.src = media.url
      preview.replaceChildren(img)
    } else {
      const video = document.createElement("video")
      video.className = MEDIA_EL_CLASS
      video.muted = true
      video.defaultMuted = true
      video.autoplay = true
      video.loop = true
      video.playsInline = true
      video.addEventListener("loadedmetadata", () => {
        if (expectedToken === token) position()
      })
      video.addEventListener("error", () => {
        if (expectedToken !== token) return
        clearPreview()
        position()
      })
      video.src = media.url
      activeVideo = video
      preview.replaceChildren(video)
    }
    position()
  }

  const showLoading = () => {
    clearPreview()
    hint.className = EXPANDED_CLASS
    preview.className = LOADING_CLASS
    preview.hidden = false
    const label = document.createElement("span")
    label.dataset.slot = "media-loading"
    label.textContent = "Loading preview…"
    preview.replaceChildren(label)
    position()
  }

  const syncPreview = () => {
    token += 1
    const currentToken = token
    if (activeRange === null) return
    if (!modifierHeld || !activeMedia) {
      clearPreview()
      position()
      return
    }
    const cached = activeMedia.getCached()
    if (cached !== null) {
      showLoadedMedia(cached, currentToken)
      return
    }
    showLoading()
    void activeMedia.load().then((loaded) => {
      if (currentToken !== token || activeRange === null || !modifierHeld) return
      if (loaded === null) {
        clearPreview()
        position()
        return
      }
      showLoadedMedia(loaded, currentToken)
    })
  }

  const show = (range: IBufferRange, text: string, options?: LinkHintOptions) => {
    action.textContent = text
    activeRange = range
    activeMedia = options?.media
    if (options?.modifier !== undefined) modifierHeld = options.modifier
    hint.hidden = false
    syncPreview()
  }

  const hide = () => {
    token += 1
    activeRange = null
    activeMedia = undefined
    clearPreview()
    hint.hidden = true
  }

  const updateModifier = (held: boolean) => {
    if (modifierHeld === held) return
    modifierHeld = held
    if (activeRange !== null && !hint.hidden) syncPreview()
  }

  const onKey = (event: KeyboardEvent) => {
    updateModifier(IS_MAC ? event.metaKey : event.ctrlKey)
  }

  const onBlur = () => {
    updateModifier(false)
  }

  window.addEventListener("keydown", onKey)
  window.addEventListener("keyup", onKey)
  window.addEventListener("blur", onBlur)

  const dispose = () => {
    hide()
    window.removeEventListener("keydown", onKey)
    window.removeEventListener("keyup", onKey)
    window.removeEventListener("blur", onBlur)
    hint.remove()
  }

  return { show, hide, dispose }
}