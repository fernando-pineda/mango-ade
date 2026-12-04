import { useEffect, useState } from "react"

import { Button, Dialog, Spinner, Text } from "rift-ds"

import type { PlaceId } from "@/lib/ipc"

import { botScreen, type Bot } from "./ipc"

type Shot = { data: string; error: null } | { data: null; error: string }

function ScreenBody({ place, bot }: { place: PlaceId; bot: Bot }) {
  const [shot, setShot] = useState<Shot | null>(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    let current = true
    botScreen(place, bot.id).then(
      (data) => {
        if (current) setShot({ data, error: null })
      },
      (failure: unknown) => {
        if (current) setShot({ data: null, error: String(failure) })
      },
    )
    return () => {
      current = false
    }
  }, [place, bot.id, version])

  return (
    <div className="flex flex-col gap-3">
      <div className="flex min-h-48 items-center justify-center gap-2 overflow-hidden rounded-[var(--radius-300)] border border-[var(--color-bg-container-border)] bg-[var(--color-bg-container-tertiary)]">
        {shot === null ? (
          <>
            <Spinner size="sm" tone="neutral" />
            <Text tone="neutral">Taking a screenshot…</Text>
          </>
        ) : null}
        {shot?.data == null ? null : <img alt={`${bot.spec.name}'s screen`} className="max-h-[70vh] w-full object-contain" src={`data:image/png;base64,${shot.data}`} />}
        {shot?.error == null ? null : (
          <Text align="center" className="p-4 break-words" role="alert" tone="neutral">
            {shot.error}
          </Text>
        )}
      </div>
      <div className="flex justify-end">
        <Button
          iconLeft="refresh"
          label="Refresh"
          size="compact"
          variant="secondary"
          onClick={() => {
            setVersion((count) => count + 1)
          }}
        />
      </div>
    </div>
  )
}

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
    <Dialog open={open} size="lg" title={`${bot.spec.name}'s screen`} onOpenChange={onOpenChange}>
      {open ? <ScreenBody bot={bot} place={place} /> : null}
    </Dialog>
  )
}
