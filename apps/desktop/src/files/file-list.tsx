import { useVirtualizer } from "@tanstack/react-virtual"
import { useEffect, useRef, type KeyboardEvent } from "react"
import { Icon, Text } from "rift-ds"

import { childOf } from "@/dialogs/directory-path"
import type { FileEntry } from "@/lib/ipc"
import { cn } from "@/lib/utils"

import { formatModified, formatSize } from "./format"

const ROW_HEIGHT = 28
const PAGE_ROWS = 10

export function opensAsFolder(entry: FileEntry): boolean {
  return entry.kind === "directory" || entry.kind === "symlink"
}

function nextIndex(key: string, index: number, count: number): number | null {
  switch (key) {
    case "ArrowDown":
      return Math.min(count - 1, index + 1)
    case "ArrowUp":
      return Math.max(0, index - 1)
    case "PageDown":
      return Math.min(count - 1, index + PAGE_ROWS)
    case "PageUp":
      return Math.max(0, index - PAGE_ROWS)
    case "Home":
      return 0
    case "End":
      return count - 1
    default:
      return null
  }
}

function FileRow({ entry, dropping }: { entry: FileEntry; dropping: boolean }) {
  const folder = entry.kind === "directory"
  return (
    <>
      <Icon className="shrink-0" name={folder ? "folder" : "draft"} size="500" tone="neutral" />
      <Text truncate as="span" className="min-w-0 flex-1" tier="paragraph-sm" tone={entry.readable ? "default" : "neutral"}>
        {entry.name}
        {entry.kind === "symlink" ? (
          <Text as="span" tier="paragraph-sm" tone="neutral">
            {" →"}
          </Text>
        ) : null}
      </Text>
      <Text numeric align="end" as="span" className="w-20 shrink-0" tier="paragraph-sm" tone="neutral">
        {entry.kind === "file" ? formatSize(entry.size) : ""}
      </Text>
      <Text truncate numeric align="end" as="span" className="w-40 shrink-0" tier="paragraph-sm" tone="neutral">
        {formatModified(entry.modifiedMs)}
      </Text>
      {dropping ? (
        <span className="pointer-events-none absolute inset-0 rounded-md ring-1 ring-(--color-action-primary-bg)" />
      ) : null}
    </>
  )
}

export function FileList({
  dir,
  entries,
  selected,
  dropDir,
  onSelect,
  onOpen,
  onUp,
}: {
  dir: string
  entries: readonly FileEntry[]
  selected: string | null
  dropDir: string | null
  onSelect: (name: string) => void
  onOpen: (entry: FileEntry) => void
  onUp: () => void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  })
  const selectedIndex = entries.findIndex((entry) => entry.name === selected)

  useEffect(() => {
    if (selectedIndex >= 0) virtualizer.scrollToIndex(selectedIndex)
  }, [selectedIndex, virtualizer])

  const onKeyDown = (event: KeyboardEvent) => {
    const current = entries[selectedIndex]
    if ((event.key === "Enter" || event.key === "ArrowRight") && current && opensAsFolder(current)) {
      event.preventDefault()
      onOpen(current)
      return
    }
    if (event.key === "Backspace" || event.key === "ArrowLeft") {
      event.preventDefault()
      onUp()
      return
    }
    const next = nextIndex(event.key, selectedIndex, entries.length)
    const target = next === null ? undefined : entries[next]
    if (next === null || !target) return
    event.preventDefault()
    onSelect(target.name)
  }

  const activeId = selectedIndex >= 0 ? `file-row-${String(selectedIndex)}` : undefined

  return (
    <div
      ref={scroller}
      aria-activedescendant={activeId}
      aria-label="Files"
      className={cn(
        "relative min-h-0 flex-1 overflow-y-auto rounded-md outline-none transition-shadow duration-150 focus-visible:ring-1 focus-visible:ring-(--color-action-primary-bg)/50 motion-reduce:transition-none",
        dropDir === dir && "ring-1 ring-(--color-action-primary-bg)",
      )}
      data-drop-dir={dir}
      role="listbox"
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((virtual) => {
          const entry = entries[virtual.index]
          if (!entry) return null
          const isSelected = virtual.index === selectedIndex
          const path = childOf(dir, entry.name)
          return (
            <div
              key={entry.name}
              aria-selected={isSelected}
              className={cn(
                "absolute inset-x-0 top-0 flex items-center gap-2 rounded-md px-2 transition-colors duration-100 motion-reduce:transition-none",
                isSelected ? "bg-(--color-action-passive-bg-active)" : "hover:bg-(--color-action-passive-bg-hover)",
              )}
              data-drop-dir={entry.kind === "directory" ? path : undefined}
              id={`file-row-${String(virtual.index)}`}
              role="option"
              style={{ height: virtual.size, transform: `translateY(${String(virtual.start)}px)` }}
              onClick={() => {
                onSelect(entry.name)
              }}
              onContextMenu={() => {
                onSelect(entry.name)
              }}
              onDoubleClick={() => {
                if (opensAsFolder(entry)) onOpen(entry)
              }}
            >
              <FileRow dropping={dropDir === path} entry={entry} />
            </div>
          )
        })}
      </div>
    </div>
  )
}
