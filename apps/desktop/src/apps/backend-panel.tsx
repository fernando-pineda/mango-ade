import { RiRestartLine, RiServerLine } from "@remixicon/react"
import { useEffect, useState } from "react"

import { Chip, type ChipColor } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control"
import { Switch } from "@/components/base/switch/switch"
import { PendingGlyph } from "@/components/pending-glyph"
import type { PlaceId } from "@/lib/ipc"
import { cx } from "@/utils/cx"

import { getBackendLogs, type App, type BackendLogs, type BackendStatus } from "./ipc"
import { backendKey, backendStatusStore, loadBackendStatus, patchApp, restartAppBackend } from "./store"

type LogKind = "build" | "runtime"

const LABELS: Record<BackendStatus["state"], string> = { building: "Building", running: "Running", stopped: "Stopped", failed: "Failed" }
const COLORS: Record<BackendStatus["state"], ChipColor> = { building: "yellow", running: "lime", stopped: "neutral", failed: "rose" }
const RUNTIME_FAILURES = ["the backend exited", "cannot start the backend"] as const
const LOG_KINDS: readonly { id: LogKind; label: string }[] = [
  { id: "runtime", label: "Runtime log" },
  { id: "build", label: "Build log" },
]

export function useBackendStatus(place: PlaceId, app: App): { status: BackendStatus | null; error: string | null } {
  const status = backendStatusStore.use((current) => current.get(backendKey(place, app.slug)) ?? null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!app.hasBackend) return
    let alive = true
    loadBackendStatus(place, app.slug).then(
      () => {
        if (alive) setError(null)
      },
      (failure: unknown) => {
        if (alive) setError(String(failure))
      },
    )
    return () => {
      alive = false
    }
  }, [place, app.slug, app.hasBackend])
  return { status, error }
}

export function BackendBadge({ status }: { status: BackendStatus | null }) {
  if (status === null) return null
  return (
    <Chip className="shrink-0 gap-1" color={COLORS[status.state]} data-backend-state={status.state} variant="caption">
      {status.state === "building" ? <PendingGlyph className="size-3" /> : <span aria-hidden className="size-1.5 rounded-full bg-current" />}
      {LABELS[status.state]}
    </Chip>
  )
}

export function BackendPanel({ place, app, className }: { place: PlaceId; app: App; className?: string }) {
  const { status, error: statusError } = useBackendStatus(place, app)
  const [picked, setPicked] = useState<{ kind: LogKind; at: number | undefined } | null>(null)
  const [logs, setLogs] = useState<BackendLogs | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const failedBuild = status?.state === "failed" && !RUNTIME_FAILURES.some((prefix) => status.error?.startsWith(prefix) === true)
  const kind: LogKind = picked !== null && picked.at === status?.updatedAtMs ? picked.kind : failedBuild ? "build" : "runtime"

  useEffect(() => {
    let alive = true
    getBackendLogs(place, app.slug).then(
      (loaded) => {
        if (alive) setLogs(loaded)
      },
      (failure: unknown) => {
        if (alive) setError(String(failure))
      },
    )
    return () => {
      alive = false
    }
  }, [place, app.slug, status?.updatedAtMs])

  const act = (work: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    work().then(
      () => {
        setBusy(false)
      },
      (failure: unknown) => {
        setBusy(false)
        setError(String(failure))
      },
    )
  }

  const text = logs === null ? "" : logs[kind]
  const problem = error ?? statusError ?? status?.error ?? null

  return (
    <section aria-label="App backend" className={cx("flex min-h-0 flex-col", className)} data-app-backend="">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-separator-border ps-3 pe-2">
        <RiServerLine aria-hidden className="size-4 text-foreground-icon-secondary" />
        <span className="flex-1 truncate text-body-2-medium text-text-primary">Backend</span>
        <BackendBadge status={status} />
        <Button
          aria-busy={busy || undefined}
          data-app-backend-restart=""
          disabled={busy || status?.state === "building"}
          leadingIcon={busy ? PendingGlyph : RiRestartLine}
          size="small"
          variant="secondary"
          onClick={() => {
            act(() => restartAppBackend(place, app.slug))
          }}
        >
          Restart
        </Button>
      </header>
      {problem === null ? null : (
        <p className="border-b border-separator-border px-3 py-2 text-caption-1-regular break-words text-text-destructive" role="alert">
          {problem}
        </p>
      )}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-separator-border px-3 py-2">
        <Switch
          data-app-backend-background=""
          isDisabled={busy}
          isSelected={app.background}
          size="sm"
          onChange={(background) => {
            act(() => patchApp(place, app.slug, { background }))
          }}
        >
          <span className="text-body-2-regular">Keep running in the background</span>
        </Switch>
        <SegmentedControl
          aria-label="Backend log"
          selectedKeys={[kind]}
          onSelectionChange={(keys) => {
            const picked = LOG_KINDS.find((choice) => keys.has(choice.id))
            if (picked) setPicked({ kind: picked.id, at: status?.updatedAtMs })
          }}
        >
          {LOG_KINDS.map((choice) => (
            <SegmentedControlItem key={choice.id} id={choice.id}>
              {choice.label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      {logs === null ? (
        <div className="flex flex-1 items-center justify-center text-foreground-icon-tertiary">
          <PendingGlyph className="size-5" />
        </div>
      ) : (
        <pre
          className="min-h-0 flex-1 overflow-auto bg-background-primary-default p-3 font-mono text-[12px] leading-5 break-words whitespace-pre-wrap text-text-secondary"
          data-app-backend-log={kind}
        >
          {text === "" ? (kind === "build" ? "No build output yet." : "Nothing logged yet. The backend writes its log to stderr.") : text}
        </pre>
      )}
    </section>
  )
}
