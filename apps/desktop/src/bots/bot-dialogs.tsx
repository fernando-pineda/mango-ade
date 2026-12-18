import { useEffect, useState } from "react"

import { PlaceSwitch } from "@/components/place-switch"
import { ConfirmDialog } from "@/dialogs/confirm-dialog"
import type { PlaceId } from "@/lib/ipc"
import { isConnected } from "@/lib/place-status"
import { ownedSessionCount, placesStore } from "@/state/places"

import { BotDialog } from "./bot-dialog"
import { forgetChat } from "./chat-store"
import { OrganizationDialogs } from "./organization-dialogs"
import { botDeletionStore, botEditorStore, botSidebarStore, botsStore, loadProviders, refreshBots, removeBot, showBot } from "./store"

function EditorDialog() {
  const editor = botEditorStore.use((current) => current)
  const places = placesStore.use((state) => state.places)
  const byPlace = botsStore.use((current) => current)
  const [shown, setShown] = useState(editor)
  const [chosen, setChosen] = useState<PlaceId | null>(null)
  if (editor !== null && editor !== shown) {
    setShown(editor)
    setChosen(editor.place)
  }
  const connected = places.filter(isConnected)
  const place =
    (shown?.bot != null
      ? shown.place
      : (connected.find((snapshot) => snapshot.place === chosen) ?? connected[0])?.place) ?? undefined
  const open = editor !== null
  useEffect(() => {
    if (open && place !== undefined) void loadProviders(place)
  }, [open, place])

  return (
    <BotDialog
      editing={shown?.bot ?? null}
      open={open}
      place={place}
      placePicker={shown?.bot == null && connected.length > 1 ? <PlaceSwitch places={connected} value={place} onValueChange={setChosen} /> : null}
      failure={place === undefined ? null : (byPlace.get(place)?.providersError ?? null)}
      providers={place === undefined ? null : (byPlace.get(place)?.providers ?? null)}
      onOpenChange={(next) => {
        if (!next) botEditorStore.set(null)
      }}
      onSaved={(saved) => {
        botEditorStore.set(null)
        if (place === undefined) return
        void refreshBots(place)
        showBot(place, saved.id)
      }}
    />
  )
}

function DeletionDialog() {
  const deletion = botDeletionStore.use((current) => current)
  const sessions = placesStore.use((state) => state.sessions)
  const [shown, setShown] = useState(deletion)
  if (deletion !== null && deletion !== shown) setShown(deletion)
  const workers = shown === null ? 0 : ownedSessionCount(sessions, shown.place, shown.bot.id)
  const workerNote =
    workers === 0
      ? ""
      : ` This also closes ${String(workers)} worker ${workers === 1 ? "session" : "sessions"}.`
  return (
    <ConfirmDialog
      confirmation={
        shown && {
          title: `Delete ${shown.bot.spec.name}?`,
          detail: `Its conversation, memory, workspace and screen are removed. This cannot be undone.${workerNote}`,
          action: "Delete",
          run: () =>
            removeBot(shown.place, shown.bot.id).then(() => {
              forgetChat(shown.place, shown.bot.id)
              botSidebarStore.set(false)
            }),
        }
      }
      open={deletion !== null}
      onOpenChange={(next) => {
        if (!next) botDeletionStore.set(null)
      }}
    />
  )
}

export function BotDialogs() {
  return (
    <>
      <EditorDialog />
      <DeletionDialog />
      <OrganizationDialogs />
    </>
  )
}
