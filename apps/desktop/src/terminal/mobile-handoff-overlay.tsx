import { Button, EmptyState } from "rift-ds"

export function MobileHandoffOverlay({
  open,
  sessionName,
  takingOver,
  onTakeover,
}: {
  open: boolean
  sessionName: string | undefined
  takingOver: boolean
  onTakeover: () => void
}) {
  if (!open) return null
  return (
    <div
      aria-label="Viewing on mobile"
      className="absolute inset-0 z-20 flex items-center justify-center bg-background/80 p-4"
      data-mobile-handoff="true"
      role="dialog"
    >
      <EmptyState
        action={
          <Button
            label={takingOver ? "Switching to desktop…" : "View on desktop"}
            loading={takingOver}
            onClick={onTakeover}
          />
        }
        description={`${sessionName ?? "This session"} is currently open on mobile. View on desktop again to take over and resize the terminal.`}
        icon="smartphone"
        title="Viewing on mobile"
        variant="bordered"
      />
    </div>
  )
}
