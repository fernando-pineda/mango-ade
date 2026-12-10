import { useState, type ReactNode } from "react"

import { Button } from "@/components/base/buttons/button"
import { Modal, ModalBody, ModalFooter, ModalHeader, useModalClose } from "@/components/base/modal/modal"
import { PendingGlyph } from "@/components/pending-glyph"

export type Confirmation = {
  title: string
  detail: string
  action: string
  run: () => Promise<void>
}

function ConfirmBody({ confirmation, children }: { confirmation: Confirmation; children?: ReactNode }) {
  const close = useModalClose()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await confirmation.run()
      close()
    } catch (failure) {
      setError(String(failure))
      setBusy(false)
    }
  }

  return (
    <>
      <ModalHeader description={confirmation.detail} showCloseButton={false} title={confirmation.title} />
      {children !== undefined || error !== null ? (
        <ModalBody className="flex flex-col gap-3">
          {children}
          {error !== null ? (
            <p className="break-words text-text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </ModalBody>
      ) : null}
      <ModalFooter>
        <Button disabled={busy} variant="secondary" onClick={close}>
          Cancel
        </Button>
        <Button
          aria-busy={busy || undefined}
          autoFocus
          disabled={busy}
          leadingIcon={busy ? PendingGlyph : undefined}
          onClick={() => {
            void confirm()
          }}
        >
          {busy ? "Working…" : confirmation.action}
        </Button>
      </ModalFooter>
    </>
  )
}

export function ConfirmDialog({
  open,
  confirmation,
  children,
  onOpenChange,
}: {
  open: boolean
  confirmation: Confirmation | null
  children?: ReactNode
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Modal isOpen={open} size="sm" onOpenChange={onOpenChange}>
      {confirmation === null ? null : <ConfirmBody confirmation={confirmation}>{children}</ConfirmBody>}
    </Modal>
  )
}
