import type { PlaceId, PlaceSnapshot, ProtocolWarning } from "@/lib/ipc"
import { report } from "@/lib/report"
import { createStore } from "@/lib/store"
import { checkForUpdates, updatesStore } from "@/state/updates"
import { settingsSectionStore, viewStore } from "@/state/view"

export type CompatibilityNotice = {
  key: string
  place: PlaceId
  label: string
  dismissible: boolean
  title: string
  description: string
}

type CompatibilityState = {
  dismissed: ReadonlySet<string>
}

export const compatibilityStore = createStore<CompatibilityState>({
  dismissed: new Set(),
})

function noticeKey(
  place: PlaceId,
  family: string,
  client: number,
  daemon: number,
  compatibilityMode: boolean,
): string {
  return `${place}:${family}:${String(client)}:${String(daemon)}:${compatibilityMode ? "compat" : "mismatch"}`
}

export function dismissCompatibilityNotice(key: string): void {
  const current = compatibilityStore.get()
  if (current.dismissed.has(key)) return
  const next = new Set(current.dismissed)
  next.add(key)
  compatibilityStore.set({ dismissed: next })
}

export function compatibilityNoticeForPlace(snapshot: PlaceSnapshot): CompatibilityNotice | null {
  if (snapshot.status.kind === "mismatch") {
    const { client, daemon, update } = snapshot.status
    return {
      key: noticeKey(snapshot.place, "protocol", client, daemon, false),
      place: snapshot.place,
      label: snapshot.label,
      dismissible: false,
      title: `${snapshot.label} version mismatch (app v${String(client)}, daemon v${String(daemon)})`,
      description:
        update === "app"
          ? "Update Mango on this device to match the host daemon."
          : `Update the Mango daemon on ${snapshot.label} to restore full compatibility.`,
    }
  }

  const warning: ProtocolWarning | null | undefined = snapshot.protocolWarning
  if (warning === null || warning === undefined) return null

  return {
    key: noticeKey(
      snapshot.place,
      warning.family,
      warning.client,
      warning.daemon,
      warning.compatibilityMode,
    ),
    place: snapshot.place,
    label: snapshot.label,
    dismissible: true,
    title: warning.compatibilityMode
      ? `${snapshot.label} running in compatibility mode`
      : `${snapshot.label} version mismatch`,
    description: warning.message,
  }
}

export function visibleCompatibilityNotices(
  places: readonly PlaceSnapshot[],
  dismissed: ReadonlySet<string>,
): CompatibilityNotice[] {
  const notices: CompatibilityNotice[] = []
  for (const snapshot of places) {
    const notice = compatibilityNoticeForPlace(snapshot)
    if (notice !== null && (!notice.dismissible || !dismissed.has(notice.key))) {
      notices.push(notice)
    }
  }
  return notices
}

export function openUpdatesSettings(): void {
  settingsSectionStore.set("updates")
  viewStore.set("settings")
  if (updatesStore.get().check === null) {
    checkForUpdates().catch(report)
  }
}
