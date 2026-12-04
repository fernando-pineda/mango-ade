import { useState, type ReactNode } from "react"
import { AlertDialog, Stack, Text } from "rift-ds"

import "./dialogs.css"

export type Confirmation = {
  title: string
  detail: string
  action: string
  run: () => Promise<void>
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
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setBusy(false)
      setError(null)
    }
  }

  const confirm = async (run: Confirmation["run"]) => {
    setBusy(true)
    setError(null)
    try {
      await run()
      onOpenChange(false)
    } catch (failure) {
      setError(String(failure))
      setBusy(false)
    }
  }

  const body =
    children == null && error === null ? null : (
      <Stack direction="column" gap="400">
        {children}
        {error !== null ? (
          <Text className="dialog-error" role="alert" tier="paragraph-sm" tone="error">
            {error}
          </Text>
        ) : null}
      </Stack>
    )

  return (
    <AlertDialog
      closeOnConfirm={false}
      confirmLabel={busy ? "Working…" : confirmation?.action}
      confirmLoading={busy}
      description={confirmation?.detail}
      open={open && confirmation !== null}
      title={confirmation?.title ?? ""}
      onConfirm={() => {
        if (confirmation !== null) void confirm(confirmation.run)
      }}
      onOpenChange={onOpenChange}
    >
      {body}
    </AlertDialog>
  )
}
