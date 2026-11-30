import { useState } from "react"

import { RefreshCwIcon } from "@/components/animate-ui/icons/refresh-cw"
import { HaloButton } from "@/components/ui/halo-button"
import { latestRelease, type Settings } from "@/lib/ipc"
import { placeText } from "@/lib/place-status"
import { placesStore } from "@/state/places"

import { Panel, SectionTitle } from "./section"

type Check = { kind: "release"; tag: string } | { kind: "none" } | { kind: "error"; text: string }

function checkText(check: Check, appVersion: string): string {
  switch (check.kind) {
    case "none":
      return "No release published yet."
    case "error":
      return `Could not check: ${check.text}`
    case "release":
      return check.tag.replace(/^v/, "") === appVersion ? `Up to date (${check.tag}).` : `Release ${check.tag} is available.`
  }
}

export function UpdatesSection({ settings }: { settings: Settings }) {
  const places = placesStore.use((state) => state.places)
  const [check, setCheck] = useState<Check | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <div className="max-w-2xl">
      <SectionTitle detail="Versions of this app and of each daemon." title="Updates" />
      <Panel>
        <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 tabular-nums">
          <dt className="text-muted-foreground">App</dt>
          <dd data-version="app">{settings.appVersion}</dd>
          {places.map((snapshot) => (
            <div key={snapshot.place} className="contents">
              <dt className="text-muted-foreground">{snapshot.label} daemon</dt>
              <dd data-version={snapshot.place}>
                {snapshot.status.kind === "connected" ? snapshot.status.daemonVersion : placeText(snapshot)}
              </dd>
            </div>
          ))}
        </dl>
      </Panel>
      <div className="flex items-center gap-3">
        <HaloButton
          isLoading={busy}
          loadingText="Checking…"
          type="button"
          onClick={() => {
            setBusy(true)
            latestRelease()
              .then(
                (tag) => {
                  setCheck(tag ? { kind: "release", tag } : { kind: "none" })
                },
                (error: unknown) => {
                  setCheck({ kind: "error", text: String(error) })
                },
              )
              .finally(() => {
                setBusy(false)
              })
          }}
        >
          <span className="flex items-center gap-1.5">
            <RefreshCwIcon animateOnHover size={14} />
            Check for updates
          </span>
        </HaloButton>
        {check ? (
          <span className={check.kind === "error" ? "text-destructive" : "text-muted-foreground"} data-update-check={check.kind}>
            {checkText(check, settings.appVersion)}
          </span>
        ) : null}
      </div>
    </div>
  )
}
