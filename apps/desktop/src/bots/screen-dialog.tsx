import { Modal, ModalHeader } from "@/components/base/modal/modal"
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
  const controlling = controlStore.use((value) => value)
  return (
    <Modal isKeyboardDismissDisabled={controlling} isOpen={open} size="xl" onOpenChange={onOpenChange}>
      <ModalHeader title={`${bot.spec.name}'s screen`} />
      <div className="mx-4 mb-0 h-[min(70vh,600px)] overflow-hidden rounded-2xl border border-separator-border">
        <DisplayViewer browser={false} target={{ kind: "bot", place, bot: bot.id }} />
      </div>
    </Modal>
  )
}
