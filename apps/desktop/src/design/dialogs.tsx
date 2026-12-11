import { useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal"

const FIELD = "h-10 w-full rounded-xl border border-border-button-default bg-background-primary-default px-3 text-body-regular text-text-primary outline-none placeholder:text-text-placeholder focus:border-border-focus-ring"

export function NameDialog({ title, label, initial, action, onSubmit, onClose }: { title: string; label: string; initial: string; action: string; onSubmit: (name: string) => void; onClose: () => void }) {
  const [name, setName] = useState(initial)
  const trimmed = name.trim()
  const submit = () => {
    if (trimmed === "") return
    onSubmit(trimmed)
    onClose()
  }
  return (
    <Modal
      isOpen
      size="sm"
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <ModalHeader title={title} />
      <ModalBody>
        <label className="flex flex-col gap-1.5">
          <span className="text-body-2-medium text-text-secondary">{label}</span>
          <input
            autoFocus
            className={FIELD}
            data-name-input=""
            maxLength={128}
            value={name}
            onChange={(event) => {
              setName(event.target.value)
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") submit()
            }}
          />
        </label>
      </ModalBody>
      <ModalFooter>
        <Button size="small" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={trimmed === ""} size="small" onClick={submit}>
          {action}
        </Button>
      </ModalFooter>
    </Modal>
  )
}

export function ConfirmDialog({ title, body, action, onConfirm, onClose }: { title: string; body: string; action: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <Modal
      isOpen
      role="alertdialog"
      size="sm"
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <ModalHeader title={title} />
      <ModalBody>
        <p className="text-body-regular text-text-secondary">{body}</p>
      </ModalBody>
      <ModalFooter>
        <Button size="small" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          size="small"
          variant="danger"
          onClick={() => {
            onConfirm()
            onClose()
          }}
        >
          {action}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
