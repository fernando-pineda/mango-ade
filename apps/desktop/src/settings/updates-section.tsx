import { CloudDownloadIcon } from "@/components/animate-ui/icons/cloud-download"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { RefreshCwIcon } from "@/components/animate-ui/icons/refresh-cw"
import { MangoLogo } from "@/components/brand/mango-logo"
import { PlaceIcon } from "@/components/place-icon"
import { Button } from "@/components/ui/button"
import { openUrl, type Settings } from "@/lib/ipc"
import { placeText } from "@/lib/place-status"
import { report } from "@/lib/report"
import { placesStore } from "@/state/places"
import { checkForUpdates, isNewerVersion, releaseUrl, updatesStore, type Check } from "@/state/updates"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

function checkText(check: Check, appVersion: string): string {
  switch (check.kind) {
    case "none":
      return "No release published yet."
    case "error":
      return `Could not check: ${check.text}`
    case "release":
      return isNewerVersion(check.tag, appVersion) ? `Release ${check.tag} is available.` : `Up to date (${check.tag}).`
  }
}

export function UpdatesSection({ settings }: { settings: Settings }) {
  const places = placesStore.use((state) => state.places)
  const { check, busy } = updatesStore.use((state) => state)
  const availableTag = check?.kind === "release" && isNewerVersion(check.tag, settings.appVersion) ? check.tag : null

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
          {availableTag ? (
            <Button
              size="xs"
              type="button"
              variant="outline"
              onClick={() => {
                openUrl(releaseUrl(availableTag)).catch(report)
              }}
            >
              <CloudDownloadIcon aria-hidden data-icon="inline-start" size={12} />
              View release
            </Button>
          ) : null}
          <Button
            aria-busy={busy || undefined}
            disabled={busy}
            size="xs"
            type="button"
            onClick={() => {
              checkForUpdates().catch(report)
            }}
          >
            {busy ? <LoaderIcon animate loop size={12} /> : null}
            {busy ? "Checking…" : "Check"}
          </Button>
        </SettingsRow>
      </SettingsGroup>
    </div>
  )
}
