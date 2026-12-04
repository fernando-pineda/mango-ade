import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { DisplayViewer } from "@/display/display-viewer"
import type { PlaceId } from "@/lib/ipc"
import { controlStore } from "@/state/display-control"

import type { Bot } from "./ipc"

export function ScreenDialog({
  open,
  place,
  bot,
  onOpenChange,
}: {
  open: boolean
  place: PlaceId
  bot: Bot
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        if (details.reason === "escape-key" && controlStore.get()) details.cancel()
        else onOpenChange(next)
      }}
    >
      <DialogContent className="w-[860px] p-5">
        <DialogTitle className="mb-3 text-[15px] font-medium">{bot.spec.name}&apos;s screen</DialogTitle>
        <div className="h-[min(70vh,600px)] overflow-hidden rounded-lg border">
          <DisplayViewer browser={false} target={{ kind: "bot", place, bot: bot.id }} />
        </div>
      </DialogContent>
    </Dialog>
  )
}
