import { useVirtualizer } from "@tanstack/react-virtual"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Dialog, Spinner, Text } from "rift-ds"

import { sessionTimeline, type PlaceId, type TimelineEntry } from "@/lib/ipc"
import { useDocumentVisible } from "@/lib/visibility"
import { timelineStore } from "@/notifications/targets"
import { placesStore, sessionKey, type SessionEntry } from "@/state/places"

const TIMELINE_REFRESH_MS = 2_000
const ROW_ESTIMATE = 40

type Loaded = { entries: TimelineEntry[]; error: string | null }

const KIND_LABEL: Record<TimelineEntry["kind"], string> = {
  message: "Message",
  status: "Status",
  computer: "Computer",
  secret: "Secret",
}

function useTimeline(place: PlaceId, session: number): Loaded | null {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const visible = useDocumentVisible()
  useEffect(() => {
    if (!visible) return
    let cancelled = false
    const load = () => {
      sessionTimeline(place, session).then(
        (entries) => {
          if (!cancelled) setLoaded({ entries, error: null })
        },
        (error: unknown) => {
          if (!cancelled) setLoaded((known) => ({ entries: known?.entries ?? [], error: String(error) }))
        },
      )
    }
    load()
    const timer = setInterval(load, TIMELINE_REFRESH_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [place, session, visible])
  return loaded
}

function useSessionName(place: PlaceId) {
  const sessions = placesStore.use((state) => state.sessions)
  return (id: number | null) => {
    if (id === null) return "owner"
    return sessions.get(sessionKey(place, id))?.session.name ?? `#${String(id)}`
  }
}

function describe(entry: TimelineEntry, name: (id: number | null) => string): string {
  switch (entry.kind) {
    case "message":
      return `${name(entry.from)} → ${name(entry.to)}: ${entry.text}`
    case "status":
      return entry.text === null ? entry.state : `${entry.state}: ${entry.text}`
    case "computer":
      return entry.action
    case "secret":
      return `used ${entry.name}`
  }
}

function TimelineList({ entry }: { entry: SessionEntry }) {
  const loaded = useTimeline(entry.place, entry.session.id)
  const name = useSessionName(entry.place)
  const scroller = useRef<HTMLDivElement>(null)
  const pinnedToEnd = useRef(true)
  const entries = loaded?.entries ?? []
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_ESTIMATE,
    overscan: 8,
  })

  useLayoutEffect(() => {
    if (pinnedToEnd.current && entries.length > 0) virtualizer.scrollToIndex(entries.length - 1, { align: "end" })
  }, [entries.length, virtualizer])

  if (loaded === null) {
    return (
      <div className="flex items-center gap-2">
        <Spinner size="sm" tone="neutral" />
        <Text tone="neutral">Loading…</Text>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      {loaded.error !== null ? (
        <Text className="break-words" role="alert" tier="paragraph-sm" tone="error">
          {loaded.error}
        </Text>
      ) : null}
      {entries.length === 0 ? <Text tone="neutral">Nothing recorded yet.</Text> : null}
      <div
        ref={scroller}
        className="max-h-[min(60vh,calc(var(--mobile-vv-height,100vh)-8rem))] overflow-y-auto"
        onScroll={(event) => {
          const element = event.currentTarget
          pinnedToEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < ROW_ESTIMATE
        }}
      >
        <ol className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((virtual) => {
            const row = entries[virtual.index]
            if (row === undefined) return null
            return (
              <li
                key={virtual.key}
                ref={virtualizer.measureElement}
                className="absolute inset-x-0 top-0 flex flex-col gap-1 border-b border-(--color-bg-container-border) py-2.5 sm:grid sm:grid-cols-[6.5rem_5rem_1fr] sm:gap-x-3 sm:py-2"
                data-index={virtual.index}
                data-timeline-kind={row.kind}
                style={{ transform: `translateY(${String(virtual.start)}px)` }}
              >
                <Text as="div" className="flex items-center gap-2 sm:contents" numeric tier="caption" tone="neutral">
                  <time className="whitespace-nowrap" dateTime={new Date(row.atMs).toISOString()}>
                    {new Date(row.atMs).toLocaleTimeString()}
                  </time>
                  <span>{KIND_LABEL[row.kind]}</span>
                </Text>
                <Text as="span" className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]" tier="paragraph-sm">
                  {describe(row, name)}
                </Text>
              </li>
            )
          })}
        </ol>
      </div>
    </div>
  )
}

export function TimelineDialog() {
  const target = timelineStore.use((key) => key)
  const entry = placesStore.use((state) => (target === null ? undefined : state.sessions.get(target)))

  return (
    <Dialog
      data-dialog="timeline"
      open={entry !== undefined}
      size="lg"
      title={entry === undefined ? "" : `Timeline of ${entry.session.name}`}
      onOpenChange={(open) => {
        if (!open) timelineStore.set(null)
      }}
    >
      {entry === undefined ? null : <TimelineList key={entry.key} entry={entry} />}
    </Dialog>
  )
}
