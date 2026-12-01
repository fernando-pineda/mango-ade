import { useState } from "react"

import { LoaderIcon } from "@/components/animate-ui/icons/loader"
import { Button } from "@/components/ui/button"
import { HaloInput } from "@/components/ui/halo-input"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { sendInput } from "@/lib/ipc"
import { placesStore, type SessionEntry } from "@/state/places"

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
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      {entry.session.statusText !== null ? (
        <p className="break-words text-muted-foreground" data-reply-status>
          {entry.session.statusText}
        </p>
      ) : null}
      <HaloInput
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
        <p className="break-words text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <DialogClose className="rounded-full px-4 text-muted-foreground transition-colors hover:text-foreground">Cancel</DialogClose>
        <Button aria-busy={busy || undefined} disabled={!ready || busy} type="submit">
          {busy ? <LoaderIcon animate loop size={13} /> : null}
          {busy ? "Sending…" : "Send"}
        </Button>
      </div>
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
    <Dialog
      open={entry !== undefined}
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent className="w-[420px] p-5" data-dialog="quick-reply">
        {entry === undefined ? null : (
          <>
            <DialogTitle className="mb-3 text-[15px] font-medium break-words">Reply to {entry.session.name}</DialogTitle>
            <ReplyForm key={entry.key} entry={entry} onDone={close} />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
