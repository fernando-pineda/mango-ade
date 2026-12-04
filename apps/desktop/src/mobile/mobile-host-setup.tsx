import { useState } from "react"

import "./mobile.css"
import { Badge, Button, Heading, Input, Panel, Stack, Text } from "rift-ds"

import { MangoLogo } from "@/components/brand/mango-logo"
import { clearPlaceBotQueues } from "@/bots/queue"
import { keepPlaces, shownBotStore } from "@/bots/store"
import { saveHost, type PlaceSnapshot, type Settings } from "@/lib/ipc"
import { useFieldId } from "@/lib/field-id"
import { placeVariant, placeText } from "@/lib/place-status"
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
  const fieldId = useFieldId()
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
    <div className="mobile-scroll mobile-host-setup" data-screen="mobile-host-setup">
      <Panel bordered className="mobile-host-setup-panel">
        <Stack gap="500">
          <Stack align="center" direction="row" gap="300">
            <MangoLogo className="mobile-host-setup-logo" />
            <Stack className="mobile-grow" gap="050">
              <Heading level={1} tier="heading-3">
                Connect to Host
              </Heading>
              <Text tier="caption" tone="neutral">
                Mango on iOS connects directly to your Host over Tailscale.
              </Text>
            </Stack>
          </Stack>

          {host ? (
            <Panel bordered padding="compact">
              <Stack align="center" direction="row" gap="200" justify="between">
                <Text truncate as="span" tier="paragraph-sm" weight="emphasis">
                  {host.label}
                </Text>
                <Badge label={placeText(host)} variant={placeVariant(host)} />
              </Stack>
            </Panel>
          ) : null}

          <Stack
            as="form"
            data-mobile-host-form
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            <Input
              autoCapitalize="none"
              autoCorrect="off"
              iconLeft="language"
              id={fieldId("address")}
              inputMode="url"
              label="Tailscale IP or address"
              name="address"
              placeholder="100.64.0.7 or 100.64.0.7:62646"
              value={address}
              onChange={(event) => {
                setAddress(event.target.value)
              }}
            />

            <Input
              autoCapitalize="none"
              autoCorrect="off"
              iconLeft="edit"
              id={fieldId("name")}
              label="Host label"
              name="name"
              placeholder="vps"
              value={name}
              onChange={(event) => {
                setName(event.target.value)
              }}
            />

            {settings?.hostError ? (
              <Text className="mobile-wrap" role="alert" tier="paragraph-sm" tone="error">
                {settings.hostError}
              </Text>
            ) : null}

            {feedback ? (
              <Text className="mobile-wrap" role="status" tier="paragraph-sm" tone={feedback.ok ? "positive" : "error"}>
                {feedback.text}
              </Text>
            ) : null}

            <Stack direction="row" justify="end">
              <Button disabled={!ready} label={busy ? "Connecting…" : "Save & Connect"} loading={busy} type="submit" />
            </Stack>
          </Stack>
        </Stack>
      </Panel>
    </div>
  )
}
