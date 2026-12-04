import { useEffect } from "react"
import { Button, Toast } from "rift-ds"

import { IS_MOBILE } from "@/lib/platform"
import {
  availableUpdateTag,
  dismissUpdate,
  startAppUpdate,
  startUpdateChecks,
  updatesStore,
  type AppInstallState,
} from "@/state/updates"

import "./shell.css"

const PHASE_LABEL = {
  downloading: "Downloading…",
  verifying: "Verifying…",
  installing: "Installing…",
  relaunching: "Relaunching…",
} as const

function installDescription(appInstall: AppInstallState, versionLabel: string | null): string {
  if (appInstall.kind === "error") return appInstall.message
  if (appInstall.kind === "busy") {
    switch (appInstall.phase) {
      case "downloading":
        return appInstall.progressPercent !== null
          ? `Downloading update… ${String(Math.round(appInstall.progressPercent))}%`
          : "Downloading update…"
      case "verifying":
        return "Verifying update…"
      case "installing":
        return "Installing update…"
      case "relaunching":
        return "Relaunching Mango…"
    }
  }
  return versionLabel ? `You are running ${versionLabel}.` : ""
}

export function UpdateToast() {
  const state = updatesStore.use((current) => current)

  useEffect(() => startUpdateChecks(), [])

  if (IS_MOBILE) return null

  const tag = availableUpdateTag(state)
  const appVersion = state.appVersion
  const versionLabel = appVersion ? (appVersion.startsWith("v") ? appVersion : `v${appVersion}`) : null
  const appInstall = state.appInstall
  const busy = appInstall.kind === "busy"
  if (tag === null || (versionLabel === null && appInstall.kind === "idle")) return null

  return (
    <Toast
      action={
        <Button
          disabled={busy}
          iconLeft="cloud_download"
          label={appInstall.kind === "busy" ? PHASE_LABEL[appInstall.phase] : "Install and relaunch"}
          loading={busy}
          size="compact"
          onClick={() => {
            void startAppUpdate(tag)
          }}
        />
      }
      className="shell-toast"
      data-update-popup={tag}
      description={installDescription(appInstall, versionLabel)}
      dismissLabel="Dismiss update notification"
      icon="system_update"
      title={`Mango ${tag} is available`}
      variant={appInstall.kind === "error" ? "error" : "info"}
      onDismiss={
        busy
          ? undefined
          : () => {
              dismissUpdate(tag)
            }
      }
    />
  )
}
