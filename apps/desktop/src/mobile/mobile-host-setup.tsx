import { useState } from "react"

import { StatusDot } from "rift-ds"
import { GlobeIcon } from "@/components/animate-ui/icons/globe"
import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { PencilIcon } from "@/components/animate-ui/icons/pencil"
import { MangoLogo } from "@/components/brand/mango-logo"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { clearPlaceBotQueues } from "@/bots/queue"
import { keepPlaces, shownBotStore } from "@/bots/store"
import { saveHost, type PlaceSnapshot, type Settings } from "@/lib/ipc"
import { placeVariant, placeText } from "@/lib/place-status"
import { cn } from "@/lib/utils"
import { pruneGone } from "@/state/workspace"
import { disposeGone } from "@/terminal/warm-terminals"

function isHostKey(key: string): boolean {
  return key.startsWith("host:")
}

export function MobileHostSetup({
  settings,
  host,
  onSaved,
}: {
  settings: Settings | null
  host: PlaceSnapshot | undefined
  onSaved: () => void
}) {
  const [address, setAddress] = useState(settings?.host?.address ?? "")
  const [name, setName] = useState(settings?.host?.name ?? "vps")
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null)
  const ready = address.trim() !== "" && !busy

  const submit = async () => {
    if (!ready) return
    setBusy(true)
    setFeedback(null)
    try {
      const moved = await saveHost(address.trim(), name.trim())
      if (moved) {
        pruneGone(isHostKey)
        disposeGone(isHostKey)
        keepPlaces([])
        clearPlaceBotQueues("host")
        if (shownBotStore.get()?.place === "host") shownBotStore.set(null)
      }
      setFeedback({ ok: true, text: moved ? "Saved. Connecting to Host…" : "Host settings saved." })
      onSaved()
    } catch (failure) {
      setFeedback({ ok: false, text: String(failure) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mobile-scroll flex min-h-0 flex-1 flex-col items-center overflow-y-auto bg-black px-5 py-8" data-screen="mobile-host-setup">
      <div className="my-auto w-full max-w-sm rounded-3xl border border-white/[0.11] bg-[#111114] p-6 shadow-2xl">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-2xl bg-white/[0.08]">
            <MangoLogo className="size-6 text-white" />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="text-[18px] font-semibold tracking-tight text-white">Connect to Host</h1>
            <p className="text-[12px] text-white/55">Mango on iOS connects directly to your Host over Tailscale.</p>
          </div>
        </div>

        {host ? (
          <div className="mb-4 flex items-center justify-between rounded-xl border border-white/[0.08] bg-black/50 px-3 py-2">
            <span className="truncate text-[13px] font-medium text-white">{host.label}</span>
            <Badge className="border-white/[0.12] bg-white/[0.04] text-white/85" variant="outline">
              <StatusDot decorative size="xs" variant={placeVariant(host)} />
              {placeText(host)}
            </Badge>
          </div>
        ) : null}

        <form
          className="flex flex-col gap-4"
          data-mobile-host-form
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <label className="flex flex-col gap-1.5">
            <span className="flex items-center gap-1.5 text-[12px] font-medium text-white/65">
              <GlobeIcon size={13} />
              Tailscale IP or address
            </span>
            <Input
              autoCapitalize="none"
              autoCorrect="off"
              inputMode="url"
              name="address"
              placeholder="100.64.0.7 or 100.64.0.7:62646"
              value={address}
              onChange={(event) => {
                setAddress(event.target.value)
              }}
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="flex items-center gap-1.5 text-[12px] font-medium text-white/65">
              <PencilIcon size={13} />
              Host label
            </span>
            <Input
              autoCapitalize="none"
              autoCorrect="off"
              name="name"
              placeholder="vps"
              value={name}
              onChange={(event) => {
                setName(event.target.value)
              }}
            />
          </label>

          {settings?.hostError ? (
            <p className="text-[12px] break-words text-red-400" role="alert">
              {settings.hostError}
            </p>
          ) : null}

          {feedback ? (
            <p className={cn("text-[12px] break-words", feedback.ok ? "text-emerald-400" : "text-red-400")} role="status">
              {feedback.text}
            </p>
          ) : null}

          <div className="mt-1 flex justify-end">
            <Button aria-busy={busy || undefined} disabled={!ready || busy} type="submit">
              {busy ? <LoaderIcon animate loop size={13} /> : null}
              {busy ? "Connecting…" : "Save & Connect"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
