import { useState } from "react"

import { ConfirmDialog } from "@/dialogs/confirm-dialog"
import { closeRequestStore, confirmClose, type CloseRequest } from "@/state/close-confirmation"

function closeDetail({ name, sessions }: CloseRequest): string {
  if (sessions === 1) return "Its process ends and the session is removed."
  const below = sessions - 1
  return `${String(sessions)} sessions will close: ${name} and the ${String(below)} ${below === 1 ? "session" : "sessions"} under it.`
}

export function CloseDialog() {
  const request = closeRequestStore.use((current) => current)
  const [shown, setShown] = useState(request)
  if (request !== null && request !== shown) setShown(request)
  const confirmation = shown && {
    title: `Close ${shown.name}?`,
    detail: closeDetail(shown),
    action: "Close",
    run: () => confirmClose(shown.key),
  }
  return (
    <ConfirmDialog
      confirmation={confirmation}
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) closeRequestStore.set(null)
      }}
    />
  )
}
