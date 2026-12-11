import { RiErrorWarningLine, RiRefreshLine } from "@remixicon/react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { PendingGlyph } from "@/components/pending-glyph"
import type { PlaceId } from "@/lib/ipc"
import { createStore } from "@/lib/store"
import { cx } from "@/utils/cx"

import { cancelAgentSend, requestAgentSend } from "./agent-send"
import { createBridge } from "./bridge"
import { appFrameUrl, callBackend, closeAppFrame, deleteAppValue, getAppValue, listAppStorage, openAppFrame, setAppValue, type App } from "./ipc"
import { backendKey, backendStatusStore, loadBackendStatus, onBackendEvent } from "./store"
import { readTheme, subscribeTheme } from "./theme-tokens"

const FRAME_TIMEOUT_MS = 10_000
const LOADED_GRACE_MS = 1500

export const storageRevisionStore = createStore(0)

function bumpStorage() {
  storageRevisionStore.set(storageRevisionStore.get() + 1)
}

type FrameState = { kind: "loading" } | { kind: "ready" } | { kind: "failed"; reason: string }

function FrameSession({
  place,
  slug,
  name,
  entry,
  app,
  onRetry,
  className,
}: {
  place: PlaceId
  slug: string
  name: string
  entry: string
  app: App
  onRetry: () => void
  className?: string
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [token, setToken] = useState<string | null>(null)
  const [state, setState] = useState<FrameState>({ kind: "loading" })
  const [opening] = useState(() => ({ app }))
  const hasBackend = app.hasBackend

  useEffect(() => {
    let alive = true
    let opened: string | null = null
    openAppFrame(place, opening.app, readTheme()).then(
      (minted) => {
        if (!alive) {
          void closeAppFrame(minted)
          return
        }
        opened = minted
        setToken(minted)
      },
      (failure: unknown) => {
        if (alive) setState({ kind: "failed", reason: String(failure) })
      },
    )
    return () => {
      alive = false
      if (opened !== null) void closeAppFrame(opened)
    }
  }, [place, opening])

  useLayoutEffect(() => {
    if (token === null) return
    const target = () => frame.current?.contentWindow ?? null
    const bridge = createBridge({
      token,
      target,
      handlers: {
        get: (key) => getAppValue(place, slug, key),
        set: async (key, value) => {
          await (value === null ? deleteAppValue(place, slug, key) : setAppValue(place, slug, key, value))
          bumpStorage()
        },
        list: async () => (await listAppStorage(place, slug)).map((entry) => entry.key),
        send: (text, botId) => requestAgentSend(place, { slug, name }, text, botId),
        backendCall: (method, params) => (hasBackend ? callBackend(place, slug, method, params) : Promise.reject(new Error("This app has no backend."))),
        backendStatus: () => (hasBackend ? loadBackendStatus(place, slug) : Promise.resolve(null)),
      },
    })
    const key = backendKey(place, slug)
    let lastStatus = backendStatusStore.get().get(key)
    const stopStatus = backendStatusStore.subscribe(() => {
      const status = backendStatusStore.get().get(key)
      if (status === undefined || status === lastStatus) return
      lastStatus = status
      bridge.sendBackendStatus(status)
    })
    const stopEvents = onBackendEvent((eventPlace, eventSlug, event, data) => {
      if (eventPlace === place && eventSlug === slug) bridge.sendBackendEvent(event, data)
    })
    const onMessage = (event: MessageEvent) => {
      if (bridge.handle(event) !== "ready") return
      bridge.sendTheme(readTheme())
      setState({ kind: "ready" })
    }
    window.addEventListener("message", onMessage)
    const unsubscribe = subscribeTheme((theme) => {
      bridge.sendTheme(theme)
    })
    const fail = (reason: string) => {
      setState((current) => (current.kind === "loading" ? { kind: "failed", reason } : current))
    }
    const timer = setTimeout(() => {
      fail("The app did not start.")
    }, FRAME_TIMEOUT_MS)
    let graceTimer: ReturnType<typeof setTimeout> | null = null
    const element = frame.current
    const onLoad = () => {
      graceTimer = setTimeout(() => {
        fail("The app could not be loaded from its machine.")
      }, LOADED_GRACE_MS)
    }
    element?.addEventListener("load", onLoad)
    return () => {
      window.removeEventListener("message", onMessage)
      element?.removeEventListener("load", onLoad)
      unsubscribe()
      stopStatus()
      stopEvents()
      clearTimeout(timer)
      if (graceTimer !== null) clearTimeout(graceTimer)
      bridge.dispose()
      cancelAgentSend(place, slug)
    }
  }, [token, place, slug, name, hasBackend])

  return (
    <div className={cx("relative min-h-0 min-w-0 flex-1 bg-background-full", className)} data-app-frame={slug}>
      {token === null ? null : (
        <iframe
          ref={frame}
          className={cx("absolute inset-0 size-full border-0", state.kind !== "ready" && "invisible")}
          referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-forms allow-modals"
          src={appFrameUrl(place, { ...opening.app, slug, entry }, token)}
          title={name}
        />
      )}
      {state.kind === "loading" ? (
        <div className="absolute inset-0 flex items-center justify-center text-foreground-icon-tertiary" data-app-frame-loading="">
          <PendingGlyph className="size-5" />
        </div>
      ) : null}
      {state.kind === "failed" ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center" data-app-frame-failed="" role="alert">
          <RiErrorWarningLine aria-hidden className="size-6 text-foreground-icon-error" />
          <p className="max-w-sm text-body-2-regular text-text-secondary">{state.reason}</p>
          <Button leadingIcon={RiRefreshLine} size="small" variant="secondary" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export function AppFrame({ place, app, reload, className }: { place: PlaceId; app: App; reload: number; className?: string }) {
  const [attempt, setAttempt] = useState(0)
  return (
    <FrameSession
      key={`${place}/${app.slug}/${app.entry}/${String(app.updatedAtMs)}/${String(reload)}/${String(attempt)}`}
      app={app}
      className={className}
      entry={app.entry}
      name={app.name}
      place={place}
      slug={app.slug}
      onRetry={() => {
        setAttempt((current) => current + 1)
      }}
    />
  )
}
