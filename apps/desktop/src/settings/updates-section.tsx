import { Button, Text } from "rift-ds"

import { MangoLogo } from "@/components/brand/mango-logo"
import { PlaceIcon } from "@/components/place-icon"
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
import "./settings.css"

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
    <div className="settings-section">
      <SectionTitle detail="Versions of this app and of each daemon." title="Updates" />
      <SettingsGroup title="Versions">
        <SettingsRow
          detail={
            appInstall.kind === "error" ? (
              <Text as="span" tier="caption" tone="error">
                {appInstall.message}
              </Text>
            ) : undefined
          }
          icon={<MangoLogo className="settings-logo" />}
          title="App"
        >
          <Text numeric as="span" data-version="app" tier="paragraph-sm">
            {settings.appVersion}
          </Text>
          {!hideAppUpdate && !IS_MOBILE && appTag ? (
            <Button
              iconLeft="cloud_download"
              label={appBusyLabel ?? "Install and relaunch"}
              loading={appBusyLabel !== null}
              size="compact"
              onClick={() => {
                void startAppUpdate(appTag)
              }}
            />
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
              <Text as="span" tier="caption" tone="error">
                {daemonState.message}
              </Text>
            ) : macLocalOlder ? (
              "Updates automatically with the Mango app."
            ) : undefined
          return (
            <SettingsRow
              key={snapshot.place}
              detail={detail}
              icon={<PlaceIcon place={snapshot.place} />}
              title={`${snapshot.label} daemon`}
            >
              {updating ? (
                <Button loading data-version={snapshot.place} label="Updating…" size="compact" />
              ) : (
                <>
                  <Text numeric as="span" data-version={snapshot.place} tier="paragraph-sm">
                    {snapshot.status.kind === "connected" ? snapshot.status.daemonVersion : placeText(snapshot)}
                  </Text>
                  {connected && daemonTarget ? (
                    <Button
                      label="Update"
                      size="compact"
                      onClick={() => {
                        void startDaemonUpdate(snapshot.place, daemonTarget)
                      }}
                    />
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
              <Text as="span" data-update-check={check.kind} tier="caption" tone={check.kind === "error" ? "error" : "neutral"}>
                {checkText(check, settings.appVersion)}
              </Text>
            ) : (
              "Compares this app with the latest GitHub release."
            )
          }
          icon="refresh"
          title="Check for updates"
        >
          <Button
            label={busy ? "Checking…" : "Check"}
            loading={busy}
            size="compact"
            onClick={() => {
              checkForUpdates().catch(report)
            }}
          />
        </SettingsRow>
      </SettingsGroup>
    </div>
  )
}
