import { useEffect, useState } from "react"

import { RefreshCwIcon } from "@/components/animate-ui/icons/refresh-cw"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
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
      <div className="flex min-h-48 items-center justify-center overflow-hidden rounded-lg border bg-black/40">
        {shot === null ? <p className="text-muted-foreground">Taking a screenshot…</p> : null}
        {shot?.data == null ? null : <img alt={`${bot.spec.name}'s screen`} className="max-h-[70vh] w-full object-contain" src={`data:image/png;base64,${shot.data}`} />}
        {shot?.error == null ? null : (
          <p className="p-4 text-center break-words text-muted-foreground" role="alert">
            {shot.error}
          </p>
        )}
      </div>
      <div className="flex justify-end">
        <Button
          size="sm"
          type="button"
          variant="outline"
          onClick={() => {
            setVersion((count) => count + 1)
          }}
        >
          <RefreshCwIcon animateOnHover size={14} />
          Refresh
        </Button>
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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[860px] p-5">
        <DialogTitle className="mb-3 text-[15px] font-medium">{bot.spec.name}&apos;s screen</DialogTitle>
        <ScreenBody bot={bot} place={place} />
      </DialogContent>
    </Dialog>
  )
}
