import { useState } from "react"
import { Button, Dialog, Input, Stack, Text } from "rift-ds"

import { sendInput } from "@/lib/ipc"
import { placesStore, type SessionEntry } from "@/state/places"

import "./notifications.css"
import { quickReplyStore } from "./targets"

const encoder = new TextEncoder()

function ReplyForm({ entry, onDone }: { entry: SessionEntry; onDone: () => void }) {
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const running = entry.session.running
  const ready = running && text.trim() !== "" && !busy

  const submit = async () => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      await sendInput(entry.place, entry.session.id, encoder.encode(text))
      await sendInput(entry.place, entry.session.id, encoder.encode("\r"))
      onDone()
    } catch (failure) {
      setError(String(failure))
      setBusy(false)
    }
  }

  return (
    <Stack
      as="form"
      direction="column"
      gap="400"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      {entry.session.statusText !== null ? (
        <Text className="quick-reply-text" data-reply-status tone="neutral">
          {entry.session.statusText}
        </Text>
      ) : null}
      <Input
        autoFocus
        aria-label="Reply"
        disabled={!running}
        name="reply"
        placeholder={running ? "Type a reply" : "This agent has ended"}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
        }}
      />
      {error !== null ? (
        <Text className="quick-reply-text" role="alert" tier="paragraph-sm" tone="error">
          {error}
        </Text>
      ) : null}
      <Stack direction="row" gap="200" justify="end">
        <Button label="Cancel" variant="tertiary" onClick={onDone} />
        <Button disabled={!ready} label={busy ? "Sending…" : "Send"} loading={busy} type="submit" />
      </Stack>
    </Stack>
  )
}

export function QuickReplyDialog() {
  const target = quickReplyStore.use((key) => key)
  const entry = placesStore.use((state) => (target === null ? undefined : state.sessions.get(target)))
  const close = () => {
    quickReplyStore.set(null)
  }

  return (
    <Dialog
      data-dialog="quick-reply"
      open={entry !== undefined}
      size="sm"
      title={entry === undefined ? "" : `Reply to ${entry.session.name}`}
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      {entry === undefined ? null : <ReplyForm key={entry.key} entry={entry} onDone={close} />}
    </Dialog>
  )
}
