import { useLayoutEffect, useRef } from "react"

import { RiSparklingLine } from "./icons"
import { agentEditStore } from "./signals"
import { designStore } from "./store"
import { cameraStore } from "./viewport"

const MAX_BOXES = 24

export function AgentEditOverlay({ worldRef }: { worldRef: React.RefObject<HTMLDivElement | null> }) {
  const edit = agentEditStore.use((value) => value)
  const boxes = useRef<(HTMLDivElement | null)[]>([])
  const ids = edit === null ? [] : edit.ids.slice(0, MAX_BOXES)
  useLayoutEffect(() => {
    const world = worldRef.current
    if (world === null || edit === null) return
    const zoom = cameraStore.get().zoom
    const origin = world.getBoundingClientRect()
    ids.forEach((id, at) => {
      const box = boxes.current[at]
      const element = world.querySelector<HTMLElement>(`[data-page-id="${String(edit.page)}"] [data-node-id="${id}"]`)
      if (box === null || box === undefined) return
      box.style.display = element === null ? "none" : "block"
      if (element === null) return
      const rect = element.getBoundingClientRect()
      box.style.left = `${String((rect.left - origin.left) / zoom)}px`
      box.style.top = `${String((rect.top - origin.top) / zoom)}px`
      box.style.width = `${String(rect.width / zoom)}px`
      box.style.height = `${String(rect.height / zoom)}px`
    })
  })
  if (edit === null) return null
  return (
    <>
      {ids.map((id, at) => (
        <div
          key={`${id}-${String(edit.at)}`}
          ref={(element) => {
            boxes.current[at] = element
          }}
          className="pointer-events-none absolute animate-pulse rounded-[2px] shadow-[0_0_0_calc(2px*var(--inv-zoom))_var(--color-accent-400)] motion-reduce:animate-none"
          data-agent-edit-box={id}
        />
      ))}
    </>
  )
}

export function AgentEditPill() {
  const page = agentEditStore.use((value) => value?.page ?? null)
  const name = designStore.use((state) => (page === null ? null : (state.pages.find((item) => item.id === page)?.name ?? null)))
  if (page === null || name === null) return null
  return (
    <div className="pointer-events-none absolute top-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-background-primary-default px-3 py-1.5 text-caption-1-medium text-text-primary shadow-[0_8px_24px_-8px_rgb(0_0_0/0.25)] ring-1 ring-border-secondary" data-agent-edit-pill="" role="status">
      <RiSparklingLine aria-hidden className="animate-pulse text-accent-500 motion-reduce:animate-none" size={14} />
      Agent editing {name}
    </div>
  )
}
