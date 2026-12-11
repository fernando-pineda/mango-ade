import { RiDeleteBinLine } from "@remixicon/react"
import { useState } from "react"

import { Button } from "@/components/base/buttons/button"
import { Input } from "@/components/base/input/input"
import { Modal, ModalBody, ModalFooter, ModalHeader, useModalClose } from "@/components/base/modal/modal"
import { Select, SelectItem } from "@/components/base/select/select"
import { PendingGlyph } from "@/components/pending-glyph"
import type { PlaceId, PlaceSnapshot } from "@/lib/ipc"

import type { App } from "./ipc"
import { appDialogStore, appsStore, createApp, patchApp, removeApp, type AppDialog } from "./store"
import { APP_TEMPLATES, isSlug, slugify, templateFiles, uniqueSlug, type AppTemplate } from "./templates"

function useRun(onDone: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = (work: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    work().then(
      () => {
        setBusy(false)
        onDone()
      },
      (failure: unknown) => {
        setBusy(false)
        setError(String(failure))
      },
    )
  }
  return { busy, error, setError, run }
}

function ErrorLine({ error }: { error: string | null }) {
  if (error === null) return null
  return (
    <p className="break-words px-4 pt-2 text-body-2-regular text-text-destructive" role="alert">
      {error}
    </p>
  )
}

function Footer({ busy, submit, danger = false }: { busy: boolean; submit: string; danger?: boolean }) {
  const close = useModalClose()
  return (
    <ModalFooter>
      <Button variant="secondary" onClick={close}>
        Cancel
      </Button>
      <Button
        aria-busy={busy || undefined}
        disabled={busy}
        leadingIcon={busy ? PendingGlyph : danger ? RiDeleteBinLine : undefined}
        type="submit"
        variant={danger ? "danger" : "primary"}
      >
        {submit}
      </Button>
    </ModalFooter>
  )
}

function NewAppForm({ place, places, onDone }: { place: PlaceId | null; places: readonly PlaceSnapshot[]; onDone: () => void }) {
  const byPlace = appsStore.use((current) => current)
  const [target, setTarget] = useState<PlaceId | null>(place ?? places[0]?.place ?? null)
  const [name, setName] = useState("")
  const [slug, setSlug] = useState<string | null>(null)
  const [template, setTemplate] = useState<AppTemplate>("starter")
  const { busy, error, setError, run } = useRun(onDone)
  const taken = new Set((target === null ? [] : (byPlace.get(target)?.apps ?? [])).map((app) => app.slug))
  const shownSlug = slug ?? uniqueSlug(slugify(name), taken)

  const submit = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (target === null) {
      setError("Connect a machine first.")
      return
    }
    if (trimmed === "") {
      setError("Enter an app name.")
      return
    }
    if (!isSlug(shownSlug)) {
      setError("The id may use lowercase letters, digits and single hyphens.")
      return
    }
    run(() => createApp(target, { slug: shownSlug, name: trimmed, files: templateFiles(template, trimmed) }))
  }

  return (
    <form className="flex min-h-0 flex-1 flex-col" data-new-app-form="" onSubmit={submit}>
      <ModalBody className="flex flex-col gap-3">
        <Input
          autoFocus
          label="Name"
          name="name"
          placeholder="Habit tracker"
          value={name}
          onChange={setName}
        />
        <Input
          hint="Lowercase letters, digits and hyphens. It cannot change later."
          label="Id"
          name="slug"
          value={shownSlug}
          onChange={(next) => {
            setSlug(next)
          }}
        />
        {places.length > 1 ? (
          <Select
            label="Machine"
            value={target}
            onChange={(next) => {
              setTarget(next === null ? null : String(next))
            }}
          >
            {places.map((snapshot) => (
              <SelectItem key={snapshot.place} id={snapshot.place} textValue={snapshot.label}>
                {snapshot.label}
              </SelectItem>
            ))}
          </Select>
        ) : null}
        <fieldset className="flex flex-col gap-1.5">
          <legend className="pb-1.5 text-body-2-medium text-text-primary">Start from</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {APP_TEMPLATES.map((choice) => {
              const selected = choice.id === template
              return (
                <button
                  key={choice.id}
                  aria-pressed={selected}
                  className={
                    selected
                      ? "flex flex-col items-start gap-0.5 rounded-xl border border-border-button-active bg-background-tertiary-default px-3 py-2 text-start"
                      : "flex flex-col items-start gap-0.5 rounded-xl border border-separator-border px-3 py-2 text-start transition-colors hover:bg-background-secondary-hover"
                  }
                  data-app-template={choice.id}
                  type="button"
                  onClick={() => {
                    setTemplate(choice.id)
                  }}
                >
                  <span className="text-body-2-medium text-text-primary">{choice.label}</span>
                  <span className="text-caption-1-regular text-text-secondary">{choice.description}</span>
                </button>
              )
            })}
          </div>
        </fieldset>
      </ModalBody>
      <ErrorLine error={error} />
      <Footer busy={busy} submit="Create app" />
    </form>
  )
}

function RenameAppForm({ place, app, onDone }: { place: PlaceId; app: App; onDone: () => void }) {
  const [name, setName] = useState(app.name)
  const [icon, setIcon] = useState(app.icon)
  const { busy, error, setError, run } = useRun(onDone)
  const submit = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (name.trim() === "") {
      setError("Enter an app name.")
      return
    }
    run(() => patchApp(place, app.slug, { name: name.trim(), icon: icon.trim() }))
  }
  return (
    <form className="flex min-h-0 flex-1 flex-col" data-rename-app-form="" onSubmit={submit}>
      <ModalBody className="flex flex-col gap-3">
        <Input autoFocus label="Name" name="name" value={name} onChange={setName} />
        <Input hint="One emoji, or empty for the default icon." label="Icon" maxLength={16} name="icon" value={icon} onChange={setIcon} />
      </ModalBody>
      <ErrorLine error={error} />
      <Footer busy={busy} submit="Save" />
    </form>
  )
}

function DeleteAppForm({ place, app, onDone }: { place: PlaceId; app: App; onDone: () => void }) {
  const { busy, error, run } = useRun(onDone)
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      data-delete-app-form=""
      onSubmit={(event) => {
        event.preventDefault()
        run(() => removeApp(place, app.slug))
      }}
    >
      <ModalBody>
        <p className="text-body-regular text-text-secondary">
          {app.name}, its files and its saved data are removed from this machine. This cannot be undone.
        </p>
      </ModalBody>
      <ErrorLine error={error} />
      <Footer busy={busy} danger submit="Delete app" />
    </form>
  )
}

function title(dialog: AppDialog | null): string {
  if (dialog === null) return ""
  if (dialog.kind === "new") return "New app"
  if (dialog.kind === "rename") return `Edit ${dialog.app.name}`
  return `Delete ${dialog.app.name}?`
}

export function AppDialogs({ places }: { places: readonly PlaceSnapshot[] }) {
  const dialog = appDialogStore.use((current) => current)
  const close = () => {
    appDialogStore.set(null)
  }
  return (
    <Modal
      isOpen={dialog !== null}
      role={dialog?.kind === "delete" ? "alertdialog" : undefined}
      size="sm"
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <ModalHeader title={title(dialog)} />
      {dialog?.kind === "new" ? <NewAppForm place={dialog.place} places={places} onDone={close} /> : null}
      {dialog?.kind === "rename" ? <RenameAppForm key={dialog.app.slug} app={dialog.app} place={dialog.place} onDone={close} /> : null}
      {dialog?.kind === "delete" ? <DeleteAppForm app={dialog.app} place={dialog.place} onDone={close} /> : null}
    </Modal>
  )
}
