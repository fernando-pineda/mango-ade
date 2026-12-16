import { RiGlobalLine, RiPencilLine } from "@remixicon/react"
import { useState } from "react"

import { MangoLogo } from "@/components/brand/mango-logo"
import { Chip } from "@/components/base/badges/chip"
import { Button } from "@/components/base/buttons/button"
import { PendingGlyph } from "@/components/pending-glyph"
import { Input } from "@/components/base/input/input"
import { keepPlaces, shownBotStore } from "@/bots/store"
import { saveHost, type PlaceSnapshot, type Settings } from "@/lib/ipc"
import { MOBILE_OS_NAME } from "@/lib/platform"
import { placeDot, placeText } from "@/lib/place-status"
import { cx } from "@/utils/cx"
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
    <div className="mobile-scroll flex min-h-0 flex-1 flex-col items-center overflow-y-auto bg-background-full px-5 py-8" data-screen="mobile-host-setup">
      <div className="my-auto w-full max-w-sm rounded-3xl border border-separator-border bg-background-secondary-default p-6 shadow-card">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-2xl bg-background-tertiary-default">
            <MangoLogo className="size-6" />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="text-title-3-semibold text-text-primary">Connect to Host</h1>
            <p className="text-body-2-regular text-text-secondary">Mango on {MOBILE_OS_NAME} connects directly to your Host over Tailscale.</p>
          </div>
        </div>

        {host ? (
          <div className="mb-4 flex items-center justify-between rounded-xl bg-background-tertiary-default px-3 py-2">
            <span className="truncate text-body-medium text-text-primary">{host.label}</span>
            <Chip className="gap-1.5" color="gray" variant="caption">
              <span className={cx("size-1.5 rounded-full", placeDot(host))} />
              {placeText(host)}
            </Chip>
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
          <Input
            autoCapitalize="none"
            autoCorrect="off"
            inputMode="url"
            label="Tailscale IP or address"
            leadingIcon={RiGlobalLine}
            name="address"
            placeholder="100.64.0.7 or 100.64.0.7:62646"
            value={address}
            onChange={setAddress}
          />
          <Input
            autoCapitalize="none"
            autoCorrect="off"
            label="Host label"
            leadingIcon={RiPencilLine}
            name="name"
            placeholder="vps"
            value={name}
            onChange={setName}
          />

          {settings?.hostError ? (
            <p className="text-body-2-regular break-words text-text-destructive" role="alert">
              {settings.hostError}
            </p>
          ) : null}

          {feedback ? (
            <p className={cx("text-body-2-regular break-words", feedback.ok ? "text-state-success-text" : "text-text-destructive")} role="status">
              {feedback.text}
            </p>
          ) : null}

          <div className="mt-1 flex justify-end">
            <Button aria-busy={busy || undefined} disabled={!ready || busy} type="submit" leadingIcon={busy ? PendingGlyph : undefined}>
              {busy ? "Connecting…" : "Save & Connect"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
