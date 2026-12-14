import { RiComputerLine, RiEyeLine, RiMicLine, RiShieldUserLine, RiVoiceprintLine, type RemixiconComponentType } from "@remixicon/react"

import { Chip } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import { SettingsGroup, SettingsRow } from "@/settings/settings-row"

import { openLivePermissionSettings, requestLivePermission, type LivePermissions, type PermissionKind, type PermissionState } from "./ipc"
import { liveStore } from "./store"

const ROWS: readonly { kind: PermissionKind; key: keyof LivePermissions; title: string; detail: string; icon: RemixiconComponentType }[] = [
  { kind: "screen_recording", key: "screenRecording", title: "Screen Recording", detail: "Lets Live Control see the screen. Frames stay in memory.", icon: RiEyeLine },
  { kind: "accessibility", key: "accessibility", title: "Accessibility", detail: "Reads buttons and fields, clicks and types for you.", icon: RiShieldUserLine },
  { kind: "microphone", key: "microphone", title: "Microphone", detail: "Hears your voice. Speech is recognized on this Mac.", icon: RiMicLine },
  { kind: "speech_recognition", key: "speechRecognition", title: "Speech Recognition", detail: "Apple on-device speech engine.", icon: RiVoiceprintLine },
]

const LABELS: Record<PermissionState, string> = {
  granted: "Granted",
  denied: "Not granted",
  not_determined: "Not asked",
  not_required: "Not needed",
}

export function needsAttention(permissions: LivePermissions | null): boolean {
  return permissions !== null && ROWS.some((row) => permissions[row.key] === "denied" || permissions[row.key] === "not_determined")
}

export function PermissionsChecklist({ always = false }: { always?: boolean }) {
  const permissions = liveStore.use((view) => view.permissions)
  const platform = liveStore.use((view) => view.status?.platform ?? null)
  if (platform === null) return null
  if (platform !== "macos") {
    if (!always) return null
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
  if (permissions === null || (!always && !needsAttention(permissions))) return null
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
            {state === "not_determined" ? (
              <Button
                size="small"
                onClick={() => {
                  void requestLivePermission(row.kind).then(update)
                }}
              >
                Grant
              </Button>
            ) : state === "denied" ? (
              <Button
                size="small"
                variant="secondary"
                onClick={() => {
                  void openLivePermissionSettings(row.kind)
                }}
              >
                Open System Settings
              </Button>
            ) : null}
          </SettingsRow>
        )
      })}
    </SettingsGroup>
  )
}
