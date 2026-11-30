import { useState } from "react"

import { RefreshCwIcon } from "@/components/animate-ui/icons/refresh-cw"
import { MangoLogo } from "@/components/brand/mango-logo"
import { PlaceIcon } from "@/components/place-icon"
import { HaloButton } from "@/components/ui/halo-button"
import { latestRelease, type Settings } from "@/lib/ipc"
import { placeText } from "@/lib/place-status"
import { placesStore } from "@/state/places"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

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
      <SettingsGroup title="Versions">
        <SettingsRow icon={<MangoLogo className="size-4" />} title="App">
          <span className="tabular-nums" data-version="app">
            {settings.appVersion}
          </span>
        </SettingsRow>
        {places.map((snapshot) => (
          <SettingsRow key={snapshot.place} icon={<PlaceIcon place={snapshot.place} size={16} />} title={`${snapshot.label} daemon`}>
            <span className="tabular-nums" data-version={snapshot.place}>
              {snapshot.status.kind === "connected" ? snapshot.status.daemonVersion : placeText(snapshot)}
            </span>
          </SettingsRow>
        ))}
      </SettingsGroup>
      <SettingsGroup title="Releases">
        <SettingsRow
          detail={
            check ? (
              <span className={check.kind === "error" ? "text-destructive" : undefined} data-update-check={check.kind}>
                {checkText(check, settings.appVersion)}
              </span>
            ) : (
              "Compares this app with the latest GitHub release."
            )
          }
          icon={<RefreshCwIcon size={16} />}
          title="Check for updates"
        >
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
            Check
          </HaloButton>
        </SettingsRow>
      </SettingsGroup>
    </div>
  )
}
