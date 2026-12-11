import { RiAddLine, RiFileCopyLine, RiMore2Line, RiPencilLine, RiSearchLine, RiDeleteBinLine } from "@remixicon/react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { useMemo, useRef, useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/base/dropdown-menu/dropdown-menu"
import { cx } from "@/utils/cx"

import { RiDraggable } from "./icons"
import { ConfirmDialog } from "./dialogs"
import { finalIndex, slotAt } from "./reorder"
import { addPage, designStore, duplicatePage, ensurePages, movePageTo, removePage, renamePageTo, setActivePage } from "./store"
import type { PageSummary } from "./types"
import { fitRect } from "./viewport"

export const PAGE_ROW = 32

export function filterPages(pages: readonly PageSummary[], query: string): PageSummary[] {
  const needle = query.trim().toLowerCase()
  return needle === "" ? [...pages] : pages.filter((page) => page.name.toLowerCase().includes(needle))
}

export function openPage(page: PageSummary) {
  setActivePage(page.id)
  void ensurePages([page.id])
  fitRect(page.bounds)
}

function RenameInput({ page, onDone }: { page: PageSummary; onDone: () => void }) {
  const [name, setName] = useState(page.name)
  const done = (save: boolean) => {
    if (save && name.trim() !== "" && name.trim() !== page.name) void renamePageTo(page.id, name.trim())
    onDone()
  }
  return (
    <input
      autoFocus
      aria-label="Page name"
      className="h-6 min-w-0 flex-1 rounded-md border border-border-focus-ring bg-background-primary-default px-1.5 text-body-2-medium text-text-primary outline-none"
      maxLength={128}
      value={name}
      onBlur={() => {
        done(true)
      }}
      onChange={(event) => {
        setName(event.target.value)
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === "Enter") done(true)
        if (event.key === "Escape") done(false)
      }}
    />
  )
}

export function PagesPanel() {
  const pages = designStore.use((state) => state.pages)
  const active = designStore.use((state) => state.activePage)
  const [query, setQuery] = useState("")
  const [renaming, setRenaming] = useState<number | null>(null)
  const [deleting, setDeleting] = useState<PageSummary | null>(null)
  const [drag, setDrag] = useState<{ page: number; from: number; slot: number } | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const shown = useMemo(() => filterPages(pages, query), [pages, query])
  const virtualizer = useVirtualizer({ count: shown.length, getScrollElement: () => scroller.current, estimateSize: () => PAGE_ROW, overscan: 12 })
  const searching = query.trim() !== ""

  const startDrag = (event: React.PointerEvent, page: PageSummary, from: number) => {
    if (searching || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const list = scroller.current
    if (list === null) return
    let current = { page: page.id, from, slot: from }
    setDrag(current)
    const move = (moved: PointerEvent) => {
      const box = list.getBoundingClientRect()
      current = { ...current, slot: slotAt(moved.clientY - box.top + list.scrollTop, PAGE_ROW, shown.length) }
      setDrag(current)
    }
    const up = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      setDrag(null)
      const index = finalIndex(current.from, current.slot)
      if (index !== current.from) void movePageTo(current.page, index)
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-design-pages="">
      <div className="flex shrink-0 items-center gap-1 px-2 pb-1.5">
        <label className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-background-tertiary-default px-2 text-text-tertiary focus-within:ring-2 focus-within:ring-border-focus-ring">
          <RiSearchLine aria-hidden className="shrink-0" size={14} />
          <input
            aria-label="Search pages"
            className="min-w-0 flex-1 bg-transparent text-body-2-regular text-text-primary outline-none placeholder:text-text-placeholder"
            placeholder={`Search ${String(pages.length)} pages`}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
            }}
          />
        </label>
        <Button
          aria-label="Add page"
          iconOnly
          leadingIcon={RiAddLine}
          size="small"
          variant="quiet"
          onClick={() => {
            void addPage(`Page ${String(pages.length + 1)}`).then((created) => {
              if (created !== undefined) fitRect(created.bounds)
            })
          }}
        />
      </div>
      <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto px-1.5" data-design-page-list="">
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const page = shown[item.index]
            if (page === undefined) return null
            const selected = page.id === active
            return (
              <div
                key={page.id}
                className={cx(
                  "group absolute inset-x-0 flex items-center gap-1 rounded-lg pr-1 pl-1",
                  selected ? "bg-background-tertiary-default text-text-primary" : "text-text-secondary hover:bg-background-tertiary-default/60",
                  drag?.page === page.id && "opacity-50",
                )}
                data-design-page={page.id}
                style={{ top: item.start, height: PAGE_ROW - 2 }}
              >
                <span
                  aria-hidden
                  className={cx("flex size-5 shrink-0 cursor-grab items-center justify-center text-foreground-icon-quaternary opacity-0 group-hover:opacity-100", searching && "invisible")}
                  onPointerDown={(event) => {
                    startDrag(event, page, item.index)
                  }}
                >
                  <RiDraggable size={14} />
                </span>
                {renaming === page.id ? (
                  <RenameInput
                    page={page}
                    onDone={() => {
                      setRenaming(null)
                    }}
                  />
                ) : (
                  <button
                    className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 text-start outline-none"
                    type="button"
                    onClick={() => {
                      openPage(page)
                    }}
                    onDoubleClick={() => {
                      setRenaming(page.id)
                    }}
                  >
                    <span className="truncate text-body-2-medium">{page.name}</span>
                    <span className="ms-auto shrink-0 text-caption-2-regular text-text-tertiary tabular-nums">{page.nodeCount}</span>
                  </button>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger aria-label={`${page.name} actions`} className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground-icon-tertiary opacity-0 group-hover:opacity-100 hover:bg-background-tertiary-hover focus-visible:opacity-100 data-popup-open:opacity-100">
                    <RiMore2Line aria-hidden size={14} />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-40">
                    <DropdownMenuGroup>
                      <DropdownMenuItem
                        onClick={() => {
                          setRenaming(page.id)
                        }}
                      >
                        <RiPencilLine size={16} />
                        Rename
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => {
                          void duplicatePage(page.id)
                        }}
                      >
                        <RiFileCopyLine size={16} />
                        Duplicate
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => {
                          setDeleting(page)
                        }}
                      >
                        <RiDeleteBinLine size={16} />
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )
          })}
          {drag !== null ? <div className="pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-accent-500" data-page-drop="" style={{ top: drag.slot * PAGE_ROW - 1 }} /> : null}
        </div>
      </div>
      {deleting !== null ? (
        <ConfirmDialog
          action="Delete page"
          body={`${deleting.name} and its ${String(deleting.nodeCount)} layers will be removed. A version is saved first, so you can restore it from Version history.`}
          title={`Delete ${deleting.name}?`}
          onClose={() => {
            setDeleting(null)
          }}
          onConfirm={() => {
            void removePage(deleting.id)
          }}
        />
      ) : null}
    </div>
  )
}
