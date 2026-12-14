import { RiArrowLeftSLine, RiArrowRightSLine, RiCloseLine } from "@remixicon/react"
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

import type { PlaceId } from "@/lib/ipc"

import { assetUrl } from "./ipc"
import { setDetail } from "./store"
import { platformOf, screenOf, variantFor } from "./view"
import type { Journey, JourneyNode, Theme } from "./types"

const SPRING = "linear(0, 0.068 5%, 0.209 10%, 0.365 15%, 0.507 20%, 0.629 25%, 0.725 30%, 0.797 35%, 0.852 40%, 0.925 50%, 0.964 60%, 0.982 70%, 0.992 80%, 0.998 90%, 1)"

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches

export function screenSequence(journey: Journey): JourneyNode[] {
  return [...journey.graph.nodes, ...journey.branches.flatMap((branch) => branch.nodes)].filter((node) => node.kind === "screen")
}

function flipFrom(source: DOMRect, target: DOMRect): string {
  return `translate(${String(source.left - target.left)}px, ${String(source.top - target.top)}px) scale(${String(source.width / target.width)}, ${String(source.height / target.height)})`
}

function sourceRect(node: string): DOMRect | null {
  const element = document.querySelector(`.ujr-viewport [data-shot="${CSS.escape(node)}"]`)
  const rect = element?.getBoundingClientRect()
  return rect === undefined || rect.width < 2 ? null : rect
}

export function Detail({ place, journey, theme, node }: { place: PlaceId; journey: Journey; theme: Theme; node: string }) {
  const sequence = useMemo(() => screenSequence(journey), [journey])
  const index = Math.max(0, sequence.findIndex((item) => item.id === node))
  const current = sequence[index]
  const frame = useRef<HTMLDivElement>(null)
  const veil = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLOListElement>(null)
  const closing = useRef(false)
  const opened = useRef(node)
  const [zoom, setZoom] = useState({ scale: 1, x: 0, y: 0, node })
  const scale = zoom.node === node ? zoom.scale : 1
  const screen = current === undefined ? undefined : screenOf(journey, current)
  const shown = screen === undefined ? null : variantFor(screen, theme)

  useLayoutEffect(() => {
    const target = frame.current?.getBoundingClientRect()
    const source = sourceRect(opened.current)
    if (target === undefined || source === null || reduced()) return
    frame.current?.animate([{ transform: flipFrom(source, target), opacity: 0.9 }, { transform: "none", opacity: 1 }], { duration: 420, easing: SPRING })
    veil.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: "ease-out" })
  }, [])

  useEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "center", behavior: reduced() ? "auto" : "smooth" })
  }, [node])

  const close = () => {
    if (closing.current) return
    closing.current = true
    const target = frame.current?.getBoundingClientRect()
    const source = sourceRect(node)
    if (target === undefined || source === null || reduced()) {
      setDetail(null)
      return
    }
    veil.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, easing: "ease-in", fill: "forwards" })
    const animation = frame.current?.animate([{ transform: "none" }, { transform: flipFrom(source, target) }], { duration: 320, easing: "cubic-bezier(0.23, 1, 0.32, 1)", fill: "forwards" })
    if (animation === undefined) setDetail(null)
    else
      void animation.finished.then(
        () => {
          setDetail(null)
        },
        () => {
          setDetail(null)
        },
      )
  }
  const go = (step: number) => {
    const next = sequence[(index + step + sequence.length) % sequence.length]
    if (next !== undefined) setDetail(next.id)
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") close()
      else if (event.key === "ArrowRight" || event.key === "ArrowDown") go(1)
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp") go(-1)
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener("keydown", key, true)
    return () => {
      window.removeEventListener("keydown", key, true)
    }
  })

  if (current === undefined || shown === null) return null
  const platform = screen === undefined ? journey.platform : platformOf(screen, journey.platform)
  return (
    <div aria-label={`${current.title} enlarged`} aria-modal="true" className="ujr-detail" data-detail={current.id} data-ujr-ui="" role="dialog">
      <div ref={veil} className="ujr-veil" />
      <ol ref={list} aria-label="Screens" className="ujr-detail-list">
        {sequence.map((item) => (
          <li key={item.id}>
            <button aria-current={item.id === current.id} type="button" onClick={() => {
              setDetail(item.id)
            }}>
              {item.title}
            </button>
          </li>
        ))}
      </ol>
      <p className="ujr-detail-caption">
        <strong>{current.title}</strong>
      </p>
      <div
        className="ujr-detail-stage"
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) close()
        }}
      >
        <div
          ref={frame}
          className="ujr-detail-image"
          data-platform={platform}
          onDoubleClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            setZoom(scale > 1 ? { scale: 1, x: 0, y: 0, node } : { scale: 2.5, x: event.clientX - rect.left, y: event.clientY - rect.top, node })
          }}
          onWheel={(event) => {
            if (!(event.ctrlKey || event.metaKey)) return
            const rect = event.currentTarget.getBoundingClientRect()
            const next = Math.min(6, Math.max(1, scale * Math.exp(-event.deltaY * 0.01)))
            setZoom({ scale: next, x: event.clientX - rect.left, y: event.clientY - rect.top, node })
          }}
        >
          <img
            alt={`${current.title}, ${shown.theme} theme`}
            draggable={false}
            height={shown.variant.height}
            src={assetUrl(place, journey.id, shown.variant.assetId)}
            style={scale > 1 ? { transform: `translate(${String(zoom.x * (1 - scale))}px, ${String(zoom.y * (1 - scale))}px) scale(${String(scale)})` } : undefined}
            width={shown.variant.width}
          />
          {shown.missing ? <span className="ujr-missing">No {theme} capture</span> : null}
        </div>
      </div>
      <div className="ujr-detail-bar">
        <button aria-label="Previous screen" className="ujr-control ujr-surface" type="button" onClick={() => {
          go(-1)
        }}>
          <RiArrowLeftSLine aria-hidden size={16} />
          Prev
        </button>
        <span className="ujr-kbd">
          {index + 1} / {sequence.length}
        </span>
        <button aria-label="Next screen" className="ujr-control ujr-surface" type="button" onClick={() => {
          go(1)
        }}>
          Next
          <RiArrowRightSLine aria-hidden size={16} />
        </button>
      </div>
      <button aria-label="Close" className="ujr-control is-icon ujr-detail-close" data-detail-close="" type="button" onClick={close}>
        <RiCloseLine aria-hidden size={18} />
      </button>
    </div>
  )
}
