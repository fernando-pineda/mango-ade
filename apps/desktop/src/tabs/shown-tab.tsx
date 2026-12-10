import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"

import { DisplayViewer } from "@/display/display-viewer"
import { setBrowserTitle } from "@/tabs/browser-titles"
import { useFileDrop } from "@/terminal/use-file-drop"
import { tabId, tabsOf } from "@/layout/tabs"
import { displaysOf, placesStore, type SessionEntry } from "@/state/places"
import { markSeen, workspaceStore } from "@/state/workspace"
import { PANE_BORDER_PX, PANE_PADDING_PX, type Box } from "@/terminal/pane-grid"
import { TerminalPane } from "@/terminal/terminal-pane"
import { pasteDropped } from "@/terminal/warm-terminals"

const INSET_PX = 2 * (PANE_BORDER_PX + PANE_PADDING_PX)

function TerminalTab({ entry }: { entry: SessionEntry }) {
  const area = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<Box | null>(null)
  const dropSession = useFileDrop("data-tab-terminal-session", (paths, key) => {
    pasteDropped(key, paths)
  })

  useLayoutEffect(() => {
    const element = area.current
    if (!element) return
    const update = (width: number, height: number) => {
      const inner = { width: Math.max(0, width - INSET_PX), height: Math.max(0, height - INSET_PX) }
      if (inner.width === 0 || inner.height === 0) return
      setBox((known) => (known?.width === inner.width && known.height === inner.height ? known : inner))
    }
    const bounds = element.getBoundingClientRect()
    update(bounds.width, bounds.height)
    const observer = new ResizeObserver(([observed]) => {
      if (observed) {
        flushSync(() => {
          update(observed.borderBoxSize[0]?.inlineSize ?? observed.contentRect.width + 2 * PANE_BORDER_PX, observed.borderBoxSize[0]?.blockSize ?? observed.contentRect.height + 2 * PANE_BORDER_PX)
        })
      }
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
    }
  }, [entry.key])

  useEffect(() => {
    markSeen(entry.key, entry.session.lastActivityMs)
  }, [entry.key, entry.session.lastActivityMs])

  return (
    <div
      ref={area}
      className="relative size-full border-transparent data-[file-hover=true]:border-accent-500"
      data-file-hover={dropSession === entry.key}
      data-tab-terminal-session={entry.key}
      style={{ borderWidth: PANE_BORDER_PX }}
    >
      <TerminalPane box={box ?? undefined} focused place={entry.place} session={entry.session.id} />
    </div>
  )
}

export function useShownTab() {
  const active = workspaceStore.use((workspace) => workspace.active)
  const stored = workspaceStore.use((workspace) => (workspace.active === null ? undefined : workspace.tabs[workspace.active]))
  const displays = placesStore.use((state) => state.displays)
  if (active === null) return null
  const tabs = tabsOf(stored, displaysOf(displays))
  return tabs.open.find((tab) => tabId(tab) === tabs.active) ?? null
}

export function ShownTab() {
  const tab = useShownTab()
  const entry = placesStore.use((state) => (tab ? state.sessions.get(tab.session) : undefined))
  if (!tab) return null
  if (!entry) return <div className="flex size-full items-center justify-center text-text-secondary">Waiting for session</div>
  if (tab.kind === "browser") {
    const id = tabId(tab)
    return (
      <DisplayViewer
        key={id}
        browser
        target={{ kind: "session", place: entry.place, session: entry.session.id, tab: tab.tab }}
        onTitle={(title) => {
          setBrowserTitle(id, title)
        }}
      />
    )
  }
  return <TerminalTab key={tabId(tab)} entry={entry} />
}