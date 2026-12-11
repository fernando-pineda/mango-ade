import { RiArrowRightSLine, RiEyeLine, RiEyeOffLine, RiImageLine, RiSubtractLine, RiStackLine, RiShapesLine, type RemixiconComponentType } from "@remixicon/react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { useMemo, useRef, useState } from "react"

import { cx } from "@/utils/cx"

import { RiCodeSSlashLine, RiFocus3Line, RiLayoutGridLine, RiLockLine, RiLockUnlockLine, RiPenNibLine, RiRectangleLine, RiCheckboxBlankCircleLine, RiText } from "./icons"
import { subtreeIds } from "./ops"
import { layerDrop, type LayerDrop } from "./reorder"
import { commit, designStore, select } from "./store"
import { ancestors, layerRows } from "./tree"
import type { DesignNode, NodeKind } from "./types"

export const LAYER_ROW = 28
const INDENT = 12

export const KIND_ICONS: Record<NodeKind, RemixiconComponentType> = {
  frame: RiFocus3Line,
  group: RiLayoutGridLine,
  rect: RiRectangleLine,
  ellipse: RiCheckboxBlankCircleLine,
  line: RiSubtractLine,
  text: RiText,
  code: RiCodeSSlashLine,
  instance: RiShapesLine,
  image: RiImageLine,
  vector: RiPenNibLine,
}

function LayerName({ node, page, renaming, onDone }: { node: DesignNode; page: number; renaming: boolean; onDone: () => void }) {
  if (!renaming) return <span className="truncate text-body-2-regular">{node.name}</span>
  return <LayerRename node={node} page={page} onDone={onDone} />
}

function LayerRename({ node, page, onDone }: { node: DesignNode; page: number; onDone: () => void }) {
  const [name, setName] = useState(node.name)
  const done = (save: boolean) => {
    if (save && name.trim() !== "" && name.trim() !== node.name) commit(page, [{ op: "update", id: node.id, set: { name: name.trim() } }])
    onDone()
  }
  return (
    <input
      autoFocus
      aria-label="Layer name"
      className="h-5 min-w-0 flex-1 rounded border border-border-focus-ring bg-background-primary-default px-1 text-body-2-regular text-text-primary outline-none"
      maxLength={128}
      value={name}
      onBlur={() => {
        done(true)
      }}
      onChange={(event) => {
        setName(event.target.value)
      }}
      onClick={(event) => {
        event.stopPropagation()
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === "Enter") done(true)
        if (event.key === "Escape") done(false)
      }}
    />
  )
}

export function LayersPanel() {
  const page = designStore.use((state) => state.activePage)
  const entry = designStore.use((state) => (state.activePage === null ? undefined : state.cache.get(state.activePage)))
  const selection = designStore.use((state) => state.selection)
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const [renaming, setRenaming] = useState<string | null>(null)
  const [drop, setDrop] = useState<(LayerDrop & { dragged: string }) | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const expanded = useMemo(() => {
    const set = new Set(opened)
    if (entry !== undefined) for (const id of selection) for (const parent of ancestors(entry.index, id)) if (!closed.has(parent.id)) set.add(parent.id)
    for (const id of closed) set.delete(id)
    return set
  }, [opened, closed, selection, entry])
  const rows = useMemo(() => (entry === undefined ? [] : layerRows(entry.index, expanded)), [entry, expanded])
  const virtualizer = useVirtualizer({ count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => LAYER_ROW, overscan: 16 })

  if (page === null || entry === undefined) {
    return <p className="px-3 py-2 text-caption-1-regular text-text-tertiary">Select a page to see its layers.</p>
  }

  const toggle = (id: string, open: boolean) => {
    const add = (set: ReadonlySet<string>) => new Set([...set, id])
    const remove = (set: ReadonlySet<string>) => new Set([...set].filter((item) => item !== id))
    setOpened(open ? add : remove)
    setClosed(open ? remove : add)
  }

  const startDrag = (event: React.PointerEvent, node: DesignNode) => {
    if (event.button !== 0 || node.locked) return
    const list = scroller.current
    if (list === null) return
    const startY = event.clientY
    const inside = subtreeIds(entry.nodes, node.id)
    let current: (LayerDrop & { dragged: string }) | null = null
    let dragging = false
    const move = (moved: PointerEvent) => {
      if (!dragging && Math.abs(moved.clientY - startY) < 4) return
      dragging = true
      const box = list.getBoundingClientRect()
      const offset = moved.clientY - box.top + list.scrollTop
      const row = Math.floor(offset / LAYER_ROW)
      const target = layerDrop(rows, row, (offset - row * LAYER_ROW) / LAYER_ROW, entry.index, node.id, inside)
      current = target === null ? null : { ...target, dragged: node.id }
      setDrop(current)
    }
    const up = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      setDrop(null)
      if (current !== null) commit(page, [{ op: "move", id: current.dragged, parent: current.parent, index: current.index }])
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
  }

  return (
    <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto px-1.5 pb-2" data-design-layers="">
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index]
          if (row === undefined) return null
          const { node } = row
          const selected = selection.includes(node.id)
          const Icon = KIND_ICONS[node.kind]
          const target = drop?.target === node.id ? drop.mode : null
          return (
            <div
              key={node.id}
              className={cx(
                "group absolute inset-x-0 flex cursor-default items-center gap-1 rounded-md pr-1",
                selected ? "bg-accent-500/12 text-text-primary" : "text-text-secondary hover:bg-background-tertiary-default/70",
                !node.visible && "opacity-55",
                target === "inside" && "ring-2 ring-accent-500 ring-inset",
              )}
              data-design-layer={node.id}
              style={{ top: item.start, height: LAYER_ROW - 2, paddingInlineStart: 4 + row.depth * INDENT }}
              onClick={(event) => {
                const next = event.shiftKey || event.metaKey || event.ctrlKey ? (selected ? selection.filter((id) => id !== node.id) : [...selection, node.id]) : [node.id]
                select(next, page)
              }}
              onDoubleClick={() => {
                setRenaming(node.id)
              }}
              onPointerDown={(event) => {
                startDrag(event, node)
              }}
            >
              {target === "above" ? <span className="pointer-events-none absolute inset-x-1 -top-px h-0.5 rounded-full bg-accent-500" /> : null}
              {target === "below" ? <span className="pointer-events-none absolute inset-x-1 -bottom-px h-0.5 rounded-full bg-accent-500" /> : null}
              <button
                aria-label={row.expanded ? `Collapse ${node.name}` : `Expand ${node.name}`}
                className={cx("flex size-4 shrink-0 items-center justify-center text-foreground-icon-tertiary", !row.expandable && "invisible")}
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  toggle(node.id, !row.expanded)
                }}
                onPointerDown={(event) => {
                  event.stopPropagation()
                }}
              >
                <RiArrowRightSLine aria-hidden className={cx("transition-transform duration-150 motion-reduce:transition-none", row.expanded && "rotate-90")} size={14} />
              </button>
              <Icon aria-hidden className={cx("shrink-0", node.kind === "frame" ? "text-accent-500" : "text-foreground-icon-tertiary")} size={14} />
              <LayerName
                node={node}
                page={page}
                renaming={renaming === node.id}
                onDone={() => {
                  setRenaming(null)
                }}
              />
              <span className="ms-auto flex shrink-0 items-center">
                <button
                  aria-label={node.visible ? `Hide ${node.name}` : `Show ${node.name}`}
                  className={cx("flex size-5 items-center justify-center rounded text-foreground-icon-tertiary hover:text-foreground-icon-primary", node.visible && "opacity-0 group-hover:opacity-100")}
                  data-layer-visibility=""
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    commit(page, [{ op: "update", id: node.id, set: { visible: !node.visible } }])
                  }}
                  onPointerDown={(event) => {
                    event.stopPropagation()
                  }}
                >
                  {node.visible ? <RiEyeLine aria-hidden size={13} /> : <RiEyeOffLine aria-hidden size={13} />}
                </button>
                <button
                  aria-label={node.locked ? `Unlock ${node.name}` : `Lock ${node.name}`}
                  className={cx("flex size-5 items-center justify-center rounded text-foreground-icon-tertiary hover:text-foreground-icon-primary", !node.locked && "opacity-0 group-hover:opacity-100")}
                  data-layer-lock=""
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    commit(page, [{ op: "update", id: node.id, set: { locked: !node.locked } }])
                  }}
                  onPointerDown={(event) => {
                    event.stopPropagation()
                  }}
                >
                  {node.locked ? <RiLockLine aria-hidden size={13} /> : <RiLockUnlockLine aria-hidden size={13} />}
                </button>
              </span>
            </div>
          )
        })}
      </div>
      {rows.length === 0 ? (
        <p className="flex items-center gap-1.5 px-2 py-1 text-caption-1-regular text-text-tertiary">
          <RiStackLine aria-hidden size={14} />
          This page is empty.
        </p>
      ) : null}
    </div>
  )
}
