import { RiCloseLine } from "@remixicon/react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"

import { cx } from "@/utils/cx"

import { RiRefreshLine } from "./icons"
import { animateElement } from "./motion-runtime"
import { motionBase } from "./motion-spec"
import { CodeInteraction, NodeView } from "./node-view"
import { designStore } from "./store"
import { tokenStyle } from "./tokens"
import { childrenOf } from "./tree"
import { breakpointLabel } from "./types"
import { previewStore } from "./viewport"

export function Preview() {
  const target = previewStore.use((value) => value)
  const entry = designStore.use((state) => (target === null ? undefined : state.cache.get(target.page)))
  const theme = designStore.use((state) => state.project?.settings.theme ?? "light")
  const tokenSet = designStore.use((state) => state.project?.settings.tokens)
  const stage = useRef<HTMLDivElement>(null)
  const [space, setSpace] = useState({ width: 1, height: 1 })
  const [run, setRun] = useState(0)
  const motions = entry === undefined || target === null ? "" : entry.nodes.filter((node) => node.motion != null).map((node) => node.id + JSON.stringify(node.motion)).join("|")
  useEffect(() => {
    const root = stage.current
    if (root === null || entry === undefined || motions === "") return
    const animations: Animation[] = []
    const cleanups: (() => void)[] = []
    for (const element of root.querySelectorAll<HTMLElement>("[data-motion-id]")) {
      const node = entry.index.byId.get(element.dataset.motionId ?? "")
      const spec = node?.motion
      if (node === undefined || spec == null) continue
      const base = motionBase(node)
      if (spec.trigger === "mount" || spec.trigger === "loop") animations.push(...animateElement(element, spec, base))
      else {
        const play = () => {
          for (const animation of element.getAnimations({ subtree: true })) animation.cancel()
          animations.push(...animateElement(element, spec, base))
        }
        const eventName = spec.trigger === "hover" ? "pointerenter" : "click"
        element.style.pointerEvents = "auto"
        element.addEventListener(eventName, play)
        cleanups.push(() => {
          element.removeEventListener(eventName, play)
        })
      }
    }
    return () => {
      for (const animation of animations) animation.cancel()
      for (const cleanup of cleanups) cleanup()
    }
  }, [entry, motions, run, target])
  useLayoutEffect(() => {
    const element = stage.current
    if (element === null) return
    const observer = new ResizeObserver(() => {
      setSpace({ width: element.clientWidth, height: element.clientHeight })
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [target])
  useEffect(() => {
    if (target === null) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") previewStore.set(null)
    }
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("keydown", onKey)
    }
  }, [target])
  if (target === null || entry === undefined) return null
  const frames = childrenOf(entry.index, null).filter((node) => node.kind === "frame")
  const frame = entry.index.byId.get(target.frame) ?? frames[0]
  if (frame === undefined) return null
  const scale = Math.min(1, (space.width - 48) / frame.width, (space.height - 48) / frame.height)
  return (
    <div aria-label={`Preview of ${frame.name}`} aria-modal className="fixed inset-0 z-100 flex flex-col bg-background-full/96 backdrop-blur-sm" data-design-preview="" role="dialog">
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-separator-border px-3">
        <span className="truncate text-body-medium text-text-primary">{frame.name}</span>
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" role="tablist" aria-label="Frames">
          {frames.map((candidate) => (
            <button
              key={candidate.id}
              aria-selected={candidate.id === frame.id}
              className={cx("shrink-0 rounded-lg px-2.5 py-1 text-caption-1-medium", candidate.id === frame.id ? "bg-background-tertiary-default text-text-primary" : "text-text-secondary hover:text-text-primary")}
              role="tab"
              type="button"
              onClick={() => {
                previewStore.set({ page: target.page, frame: candidate.id })
              }}
            >
              {candidate.frame === null ? candidate.name : `${breakpointLabel(candidate.frame.breakpoint)} · ${String(Math.round(candidate.width))}`}
            </button>
          ))}
        </div>
        {motions !== "" ? (
          <button
            aria-label="Replay animations"
            className="flex size-9 shrink-0 items-center justify-center rounded-xl text-foreground-icon-secondary hover:bg-background-tertiary-default"
            data-preview-replay=""
            type="button"
            onClick={() => {
              setRun((value) => value + 1)
            }}
          >
            <RiRefreshLine aria-hidden size={18} />
          </button>
        ) : null}
        <button
          aria-label="Close preview"
          className="flex size-9 shrink-0 items-center justify-center rounded-xl text-foreground-icon-secondary hover:bg-background-tertiary-default"
          type="button"
          onClick={() => {
            previewStore.set(null)
          }}
        >
          <RiCloseLine aria-hidden size={18} />
        </button>
      </div>
      <div ref={stage} className="relative min-h-0 flex-1 overflow-hidden">
        <div
          className={cx("absolute top-1/2 left-1/2 overflow-hidden rounded-xl shadow-[0_24px_60px_-20px_rgb(0_0_0/0.35)]", theme === "dark" && "dark")}
          style={{ ...(tokenSet === undefined ? {} : tokenStyle(tokenSet)), width: frame.width, height: frame.height, transform: `translate(-50%, -50%) scale(${String(scale)})` }}
        >
          <CodeInteraction value>
            <NodeView slot={null} index={entry.index} live node={{ ...frame, x: 0, y: 0 }} page={null} />
          </CodeInteraction>
        </div>
      </div>
    </div>
  )
}
