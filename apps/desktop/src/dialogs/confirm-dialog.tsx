import { useState, type ReactNode } from "react"

import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"

export type Confirmation = {
  title: string
  detail: string
  action: string
  run: () => Promise<void>
}

function ConfirmBody({
  confirmation,
  children,
  onDone,
}: {
  confirmation: Confirmation
  children?: ReactNode
  onDone: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await confirmation.run()
      onDone()
    } catch (failure) {
      setError(String(failure))
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="break-words text-muted-foreground">{confirmation.detail}</p>
      {children}
      {error !== null ? <p className="break-words text-destructive" role="alert">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <DialogClose className="rounded-full px-4 text-muted-foreground transition-colors hover:text-foreground">Cancel</DialogClose>
        <Button
          aria-busy={busy || undefined}
          autoFocus
          disabled={busy}
          type="button"
          onClick={() => {
            void confirm()
          }}
        >
          {busy ? <LoaderIcon animate loop size={13} /> : null}
          {busy ? "Working…" : confirmation.action}
        </Button>
      </div>
    </div>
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[380px] p-5">
        {confirmation === null ? null : (
          <>
            <DialogTitle className="mb-3 text-[15px] font-medium break-words">{confirmation.title}</DialogTitle>
            <ConfirmBody
              confirmation={confirmation}
              onDone={() => {
                onOpenChange(false)
              }}
            >
              {children}
            </ConfirmBody>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
