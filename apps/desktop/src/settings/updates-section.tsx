import { RiDownloadCloud2Line, RiRefreshLine } from "@remixicon/react"
import { MangoLogo } from "@/components/brand/mango-logo"
import { PlaceIcon } from "@/components/place-icon"
import { Button } from "@/components/base/buttons/button"
import { PendingGlyph } from "@/components/pending-glyph"
import { isLocalPlace, type Settings } from "@/lib/ipc"
import { placeText } from "@/lib/place-status"
import { IS_MAC, IS_MOBILE } from "@/lib/platform"
import { report } from "@/lib/report"
import { placesStore } from "@/state/places"
import {
  checkForUpdates,
  isNewerVersion,
  startAppUpdate,
  startDaemonUpdate,
  targetDaemonTag,
  updatesStore,
  type AppInstallState,
  type Check,
} from "@/state/updates"

import { SectionTitle } from "./section"
import { SettingsGroup, SettingsRow } from "./settings-row"

const APP_INSTALL_LABEL = {
  downloading: "Downloading…",
  verifying: "Verifying…",
  installing: "Installing…",
  relaunching: "Relaunching…",
} as const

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

function appInstallLabel(appInstall: AppInstallState): string | null {
  return appInstall.kind === "busy" ? APP_INSTALL_LABEL[appInstall.phase] : null
}

export function UpdatesSection({ settings, hideAppUpdate = false }: { settings: Settings; hideAppUpdate?: boolean }) {
  const places = placesStore.use((state) => state.places)
  const { check, busy, appInstall, daemonUpdates } = updatesStore.use((state) => state)
  const shownPlaces = IS_MOBILE ? places.filter((snapshot) => !isLocalPlace(snapshot.place)) : places
  const checkedTag = check?.kind === "release" && isNewerVersion(check.tag, settings.appVersion) ? check.tag : null
  const appTag = appInstall.kind === "idle" ? checkedTag : appInstall.tag
  const appBusyLabel = appInstallLabel(appInstall)

  return (
    <div className="max-w-2xl">
      <SectionTitle detail="Versions of this app and of each daemon." title="Updates" />
      <SettingsGroup title="Versions">
        <SettingsRow
          detail={
            appInstall.kind === "error" ? <span className="text-text-destructive">{appInstall.message}</span> : undefined
          }
          icon={<MangoLogo className="size-4" />}
          title="App"
        >
          <span className="tabular-nums" data-version="app">
            {settings.appVersion}
          </span>
          {!hideAppUpdate && !IS_MOBILE && appTag ? (
            <Button
              disabled={appBusyLabel !== null}
              size="xs"
              leadingIcon={appBusyLabel !== null ? PendingGlyph : RiDownloadCloud2Line}
              onClick={() => {
                void startAppUpdate(appTag)
              }}
            >
              {appBusyLabel ?? "Install and relaunch"}
            </Button>
          ) : null}
        </SettingsRow>
        {shownPlaces.map((snapshot) => {
          const daemonState = daemonUpdates[snapshot.place]
          const updating = snapshot.status.kind === "updating" || daemonState?.kind === "updating"
          const connected = snapshot.status.kind === "connected"
          const managedByMacApp = IS_MAC && isLocalPlace(snapshot.place)
          const daemonTarget =
            snapshot.status.kind === "connected" && !managedByMacApp
              ? targetDaemonTag(snapshot.status.daemonVersion, settings.appVersion, check)
              : null
          const macLocalOlder =
            managedByMacApp &&
            snapshot.status.kind === "connected" &&
            targetDaemonTag(snapshot.status.daemonVersion, settings.appVersion, check) !== null
          const detail =
            daemonState?.kind === "unsupported" ? (
              "Update this daemon once manually to enable one-click updates."
            ) : daemonState?.kind === "error" ? (
              <span className="text-text-destructive">{daemonState.message}</span>
            ) : macLocalOlder ? (
              "Updates automatically with the Mango app."
            ) : undefined
          return (
            <SettingsRow
              key={snapshot.place}
              detail={detail}
              icon={<PlaceIcon place={snapshot.place} size={16} />}
              title={`${snapshot.label} daemon`}
            >
              {updating ? (
                <Button disabled data-version={snapshot.place} size="xs" leadingIcon={PendingGlyph}>
                  Updating…
                </Button>
              ) : (
                <>
                  <span className="tabular-nums" data-version={snapshot.place}>
                    {snapshot.status.kind === "connected" ? snapshot.status.daemonVersion : placeText(snapshot)}
                  </span>
                  {connected && daemonTarget ? (
                    <Button
                      size="xs"
                      onClick={() => {
                        void startDaemonUpdate(snapshot.place, daemonTarget)
                      }}
                    >
                      Update
                    </Button>
                  ) : null}
                </>
              )}
            </SettingsRow>
          )
        })}
      </SettingsGroup>
      <SettingsGroup title="Releases">
        <SettingsRow
          detail={
            check ? (
              <span className={check.kind === "error" ? "text-text-destructive" : undefined} data-update-check={check.kind}>
                {checkText(check, settings.appVersion)}
              </span>
            ) : (
              "Compares this app with the latest GitHub release."
            )
          }
          icon={<RiRefreshLine size={16} />}
          title="Check for updates"
        >
          <Button
            aria-busy={busy || undefined}
            disabled={busy}
            size="xs"
            leadingIcon={busy ? PendingGlyph : undefined}
            onClick={() => {
              checkForUpdates().catch(report)
            }}
          >
            {busy ? "Checking…" : "Check"}
          </Button>
        </SettingsRow>
      </SettingsGroup>
    </div>
  )
}
