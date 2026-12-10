import { useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { PendingGlyph } from "@/components/pending-glyph"
import { Input } from "@/components/base/input/input"
import { Modal, ModalBody, ModalFooter, ModalHeader, useModalClose } from "@/components/base/modal/modal"
import { sendInput } from "@/lib/ipc"
import { placesStore, type SessionEntry } from "@/state/places"

import { quickReplyStore } from "./targets"

const encoder = new TextEncoder()

function ReplyForm({ entry, onDone }: { entry: SessionEntry; onDone: () => void }) {
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const close = useModalClose()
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
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <ModalBody className="flex flex-col gap-3">
        {entry.session.statusText !== null ? (
          <p className="break-words text-text-secondary" data-reply-status>
            {entry.session.statusText}
          </p>
        ) : null}
        <Input
          autoFocus
          aria-label="Reply"
          isDisabled={!running}
          name="reply"
          placeholder={running ? "Type a reply" : "This agent has ended"}
          value={text}
          onChange={setText}
        />
        {error !== null ? (
          <p className="break-words text-text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={close}>
          Cancel
        </Button>
        <Button aria-busy={busy || undefined} disabled={!ready || busy} leadingIcon={busy ? PendingGlyph : undefined} type="submit">
          {busy ? "Sending…" : "Send"}
        </Button>
      </ModalFooter>
    </form>
  )
}

export function QuickReplyDialog() {
  const target = quickReplyStore.use((key) => key)
  const entry = placesStore.use((state) => (target === null ? undefined : state.sessions.get(target)))
  const close = () => {
    quickReplyStore.set(null)
  }

  return (
    <Modal
      isOpen={entry !== undefined}
      size="sm"
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      {entry === undefined ? null : (
        <div className="flex min-h-0 flex-col gap-2" data-dialog="quick-reply">
          <ModalHeader title={`Reply to ${entry.session.name}`} />
          <ReplyForm key={entry.key} entry={entry} onDone={close} />
        </div>
      )}
    </Modal>
  )
}
