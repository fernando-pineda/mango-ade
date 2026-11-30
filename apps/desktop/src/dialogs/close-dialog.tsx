import { useState } from "react"

import { Checkbox } from "@/components/ui/checkbox"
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
  const [dontShowAgain, setDontShowAgain] = useState(false)
  if (request !== null && request !== shown) {
    setShown(request)
    setDontShowAgain(false)
  }
  const confirmation = shown && {
    title: `Close ${shown.name}?`,
    detail: closeDetail(shown),
    action: "Close",
    run: () => confirmClose(shown.key, dontShowAgain),
  }
  return (
    <ConfirmDialog
      confirmation={confirmation}
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) closeRequestStore.set(null)
      }}
    >
      <label className="flex w-fit cursor-default items-center gap-2 text-muted-foreground" data-close-dont-show>
        <Checkbox checked={dontShowAgain} onCheckedChange={setDontShowAgain} />
        Don&apos;t show again
      </label>
    </ConfirmDialog>
  )
}
