import { RiDatabase2Line, RiDeleteBinLine } from "@remixicon/react"
import { useEffect, useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { PendingGlyph } from "@/components/pending-glyph"
import type { PlaceId } from "@/lib/ipc"
import { cx } from "@/utils/cx"

import { storageRevisionStore } from "./app-frame"
import { clearAppStorage, deleteAppValue, listAppStorage, type App, type KvEntry } from "./ipc"

export function StoragePanel({ place, app, className }: { place: PlaceId; app: App; className?: string }) {
  const revision = storageRevisionStore.use((current) => current)
  const [entries, setEntries] = useState<readonly KvEntry[] | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [local, setLocal] = useState(0)

  useEffect(() => {
    let alive = true
    listAppStorage(place, app.slug).then(
      (listed) => {
        if (alive) setEntries(listed)
      },
      (failure: unknown) => {
        if (alive) setError(String(failure))
      },
    )
    return () => {
      alive = false
    }
  }, [place, app.slug, revision, local])

  const act = (work: Promise<void>) => {
    setError(null)
    work.then(
      () => {
        setLocal((current) => current + 1)
      },
      (failure: unknown) => {
        setError(String(failure))
      },
    )
  }

  return (
    <section aria-label="App storage" className={cx("flex min-h-0 flex-col", className)} data-app-storage="">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-separator-border ps-3 pe-2">
        <RiDatabase2Line aria-hidden className="size-4 text-foreground-icon-secondary" />
        <span className="flex-1 truncate text-body-2-medium text-text-primary">Storage</span>
        <span className="text-caption-1-regular text-text-tertiary tabular-nums">{entries?.length ?? 0} keys</span>
        <Button
          data-app-storage-clear=""
          disabled={entries === null || entries.length === 0}
          size="small"
          variant={confirming ? "danger" : "secondary"}
          onBlur={() => {
            setConfirming(false)
          }}
          onClick={() => {
            if (!confirming) {
              setConfirming(true)
              return
            }
            setConfirming(false)
            act(clearAppStorage(place, app.slug))
          }}
        >
          {confirming ? "Confirm clear" : "Clear all"}
        </Button>
      </header>
      {error === null ? null : (
        <p className="border-b border-separator-border px-3 py-2 text-caption-1-regular break-words text-text-destructive" role="alert">
          {error}
        </p>
      )}
      {entries === null ? (
        <div className="flex flex-1 items-center justify-center text-foreground-icon-tertiary">
          <PendingGlyph className="size-5" />
        </div>
      ) : entries.length === 0 ? (
        <p className="p-4 text-body-2-regular text-text-secondary">Nothing saved yet. The app saves data with window.mango.storage.</p>
      ) : (
        <ul className="min-h-0 flex-1 divide-y divide-separator-border overflow-y-auto">
          {entries.map((entry) => (
            <li key={entry.key} className="flex items-start gap-2 px-3 py-2" data-app-storage-key={entry.key}>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-body-2-medium text-text-primary">{entry.key}</span>
                <code className="line-clamp-3 font-mono text-caption-1-regular break-all text-text-secondary">{entry.value}</code>
              </div>
              <Button
                iconOnly
                aria-label={`Delete ${entry.key}`}
                leadingIcon={RiDeleteBinLine}
                size="xs"
                variant="quiet"
                onClick={() => {
                  act(deleteAppValue(place, app.slug, entry.key))
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
