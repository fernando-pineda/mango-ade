import { RiComputerLine, RiEyeLine, RiMicLine, RiShieldUserLine, type RemixiconComponentType } from "@remixicon/react"

import { useEffect } from "react"

import { Chip } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import { report } from "@/lib/report"
import { SettingsGroup, SettingsRow } from "@/settings/settings-row"

import { openLivePermissionSettings, requestLivePermission, type LivePermissions, type PermissionKind, type PermissionState } from "./ipc"
import { liveStore, refreshPermissions } from "./store"

const ROWS: readonly { kind: PermissionKind; key: keyof LivePermissions; title: string; detail: string; icon: RemixiconComponentType }[] = [
  { kind: "screen_recording", key: "screenRecording", title: "Screen Recording", detail: "Lets Live Control see the screen. Frames stay in memory.", icon: RiEyeLine },
  { kind: "accessibility", key: "accessibility", title: "Accessibility", detail: "Reads buttons and fields, clicks and types for you.", icon: RiShieldUserLine },
  { kind: "microphone", key: "microphone", title: "Microphone", detail: "Hears your voice. Speech is recognized on this Mac.", icon: RiMicLine },
]

const LABELS: Record<PermissionState, string> = {
  granted: "Granted",
  denied: "Not granted",
  not_determined: "Not asked",
  not_required: "Not needed",
}

function useFreshPermissions() {
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") refreshPermissions().catch(report)
    }
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [])
}

export function PermissionsChecklist() {
  const permissions = liveStore.use((view) => view.permissions)
  const platform = liveStore.use((view) => view.status?.platform ?? null)
  useFreshPermissions()
  if (platform === null) return null
  if (platform !== "macos") {
    return (
      <SettingsGroup data-live-permissions="linux" title="Permissions">
        <SettingsRow
          detail={platform === "linux" ? "The X11 driver needs no system permissions. Voice runs only in the macOS app." : "Live Control runs on macOS and Linux."}
          icon={<RiComputerLine size={16} />}
          title={platform === "linux" ? "Linux desktop" : "Unsupported system"}
        />
      </SettingsGroup>
    )
  }
  if (permissions === null) return null
  const update = (next: LivePermissions) => {
    liveStore.set({ ...liveStore.get(), permissions: next })
  }
  return (
    <SettingsGroup data-live-permissions="macos" title="Permissions">
      {ROWS.map((row) => {
        const state = permissions[row.key]
        return (
          <SettingsRow key={row.kind} data-live-permission={row.kind} detail={row.detail} icon={<row.icon size={16} />} title={row.title}>
            <Chip color={state === "granted" ? "lime" : state === "denied" ? "rose" : "yellow"} variant="caption">
              {LABELS[state]}
            </Chip>
            {state === "denied" || state === "not_determined" ? (
              <>
                <Button
                  size="small"
                  onClick={() => {
                    requestLivePermission(row.kind).then(update).catch(report)
                  }}
                >
                  Grant
                </Button>
                <Button
                  size="small"
                  variant="secondary"
                  onClick={() => {
                    openLivePermissionSettings(row.kind).catch(report)
                  }}
                >
                  Open System Settings
                </Button>
              </>
            ) : null}
          </SettingsRow>
        )
      })}
    </SettingsGroup>
  )
}
