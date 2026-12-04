import { useEffect, useState } from "react"

import { Button, Dialog, Spinner, Text } from "rift-ds"

import type { PlaceId } from "@/lib/ipc"

import { botScreen, type Bot } from "./ipc"
import "./bot-dialogs.css"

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
    <div className="bot-dialogs-stack-md">
      <div className="bot-dialogs-screen-frame">
        {shot === null ? (
          <>
            <Spinner size="sm" tone="neutral" />
            <Text tone="neutral">Taking a screenshot…</Text>
          </>
        ) : null}
        {shot?.data == null ? null : <img alt={`${bot.spec.name}'s screen`} className="bot-dialogs-screen-image" src={`data:image/png;base64,${shot.data}`} />}
        {shot?.error == null ? null : (
          <Text align="center" className="bot-dialogs-screen-error" role="alert" tone="neutral">
            {shot.error}
          </Text>
        )}
      </div>
      <div className="bot-dialogs-footer">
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
